'use strict';
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const { execFileSync } = require('child_process');

const VALID_C_STANDARDS = ['c89', 'c99', 'c11', 'c17', 'c23', 'gnu89', 'gnu99', 'gnu11', 'gnu17', 'gnu23'];
const VALID_CPP_STANDARDS = [
  'c++98', 'c++03', 'c++11', 'c++14', 'c++17', 'c++20', 'c++23',
  'gnu++98', 'gnu++03', 'gnu++11', 'gnu++14', 'gnu++17', 'gnu++20', 'gnu++23'
];
const INTELLISENSE_MODE_RE = /^(windows|linux|macos)-(gcc|clang|msvc)-(x86|x64|arm|arm64)$/;
const EXEC_TIMEOUT_MS = 5000;

function isValidCStandard(v) {
  return typeof v === 'string' && VALID_C_STANDARDS.includes(v);
}
function isValidCppStandard(v) {
  return typeof v === 'string' && VALID_CPP_STANDARDS.includes(v);
}

function currentOsPrefix() {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'macos';
  return 'linux';
}

function parseIntelliSenseMode(v) {
  const m = typeof v === 'string' ? INTELLISENSE_MODE_RE.exec(v) : null;
  return m ? { os: m[1], compiler: m[2], arch: m[3] } : null;
}

// A well-formed mode that belongs to THIS operating system. A value that only matches the
// pattern but names another OS (e.g. "macos-clang-arm64" arriving on Windows via Settings Sync)
// is not valid here.
function isValidIntelliSenseMode(v) {
  const parsed = parseIntelliSenseMode(v);
  return Boolean(parsed) && parsed.os === currentOsPrefix();
}

// "x86_64-w64-mingw32", "aarch64-linux-gnu", "arm64-apple-darwin23.2.0", "i686-w64-mingw32" ...
function archFromTriple(triple) {
  const t = String(triple || '').trim().toLowerCase();
  if (/^(x86_64|amd64|x64)/.test(t)) return 'x64';
  if (/^(aarch64|arm64)/.test(t)) return 'arm64';
  if (/^(i[3-6]86|x86)/.test(t)) return 'x86';
  if (/^arm/.test(t)) return 'arm';
  return null;
}

// What the COMPILER builds for (not what this PC is): an x64 MinGW on Windows-on-ARM, or an
// arm64 clang under a Rosetta-run (x64) VS Code, must be described by the compiler's own target.
function detectTargetArch(compilerPath) {
  try {
    const out = execFileSync(compilerPath, ['-dumpmachine'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: EXEC_TIMEOUT_MS,
      windowsHide: true
    });
    return archFromTriple(out);
  } catch (e) {
    return null;
  }
}

function intelliSenseModeFor(isWin, isMac, arch) {
  let a = arch || (process.arch === 'arm64' ? 'arm64' : 'x64');
  if (isWin) return `windows-gcc-${a}`;
  if (isMac) {
    if (a !== 'x64' && a !== 'arm64') a = process.arch === 'arm64' ? 'arm64' : 'x64';
    return `macos-clang-${a}`;
  }
  return `linux-gcc-${a}`;
}

// The stored mode is current if it names this OS and the compiler's architecture. The middle part
// (gcc / clang) is left alone, so a deliberate "windows-clang-x64" is respected.
function intelliSenseModeIsCurrent(value, expected) {
  const have = parseIntelliSenseMode(value);
  const want = parseIntelliSenseMode(expected);
  return Boolean(have && want) && have.os === want.os && have.arch === want.arch;
}

// A compiler folder added to the User PATH only reaches processes started *after* the change.
// Terminals opened by an already-running VS Code window would not see it, so g++ (and the DLLs
// that programs built with it need, e.g. libstdc++-6.dll) would be missing there until VS Code
// is fully restarted. The folder is therefore added to VS Code's own terminal PATH for every new
// terminal. It goes at the END, so any tool you already have (cmake, ninja, gdb, ...) still wins
// over the copies that ship inside MinGW. Existing entries in the setting are kept.
async function ensureTerminalPath(binDir, target, log) {
  const key = 'terminal.integrated.env.windows';
  const dir = path.win32.normalize(binDir).replace(/[\\/]+$/, '');
  const config = vscode.workspace.getConfiguration();
  const inspected = config.inspect(key);
  const current = inspected && inspected.globalValue && typeof inspected.globalValue === 'object' ? inspected.globalValue : {};

  const pathKey = Object.keys(current).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const existing = typeof current[pathKey] === 'string' ? current[pathKey] : null;
  const norm = (p) => p.trim().replace(/[\\/]+$/, '').toLowerCase();

  // Older Setify versions put the folder FIRST ("<dir>;${env:PATH}"). Move that exact value to the end.
  if (existing !== null && existing === `${dir};\${env:PATH}`) {
    await config.update(key, { ...current, [pathKey]: `\${env:PATH};${dir}` }, target);
    return;
  }

  const alreadyThere = (existing || '').split(';').some((p) => p.trim() && norm(p) === dir.toLowerCase());
  if (alreadyThere) return;

  const newValue = existing ? `${existing.replace(/[;\s]+$/, '')};${dir}` : `\${env:PATH};${dir}`;
  await config.update(key, { ...current, [pathKey]: newValue }, target);
  if (typeof log === 'function') {
    log('Added the compiler folder to VS Code\'s terminal PATH — open a new terminal to use g++ there right away.');
  }
}

async function wireGlobalVscode(binDir, binaryName, options = {}) {
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';
  const compilerBinary = binaryName || 'g++';

  const exeName = isWin ? `${compilerBinary}.exe` : compilerBinary;
  const compilerPath = path.join(binDir, exeName).replace(/\\/g, '/');

  const config = vscode.workspace.getConfiguration();
  const target = vscode.ConfigurationTarget.Global;

  await config.update('C_Cpp.default.compilerPath', compilerPath, target);

  const expectedMode = intelliSenseModeFor(isWin, isMac, detectTargetArch(compilerPath));
  if (!intelliSenseModeIsCurrent(config.get('C_Cpp.default.intelliSenseMode'), expectedMode)) {
    await config.update('C_Cpp.default.intelliSenseMode', expectedMode, target);
  }

  const existingCStandard = config.get('C_Cpp.default.cStandard');
  if (!isValidCStandard(existingCStandard)) {
    await config.update('C_Cpp.default.cStandard', 'c17', target);
  }

  const existingCppStandard = config.get('C_Cpp.default.cppStandard');
  if (!isValidCppStandard(existingCppStandard)) {
    await config.update('C_Cpp.default.cppStandard', 'c++17', target);
  }

  if (isWin && options.terminalPath) {
    try {
      await ensureTerminalPath(binDir, target, options.log);
    } catch (e) {
      // Not critical: Run/debug use the full compiler path, and a VS Code restart picks up the User PATH.
      if (typeof options.log === 'function') options.log(`Could not update the terminal PATH (${e.message}) — restart VS Code if g++ is not found in a terminal.`);
    }
  }

  return compilerPath;
}

function isGloballyWired() {
  const config = vscode.workspace.getConfiguration();
  const compilerPath = config.get('C_Cpp.default.compilerPath');
  if (!compilerPath || !fs.existsSync(compilerPath)) return false;

  try {
    const output = execFileSync(compilerPath, ['--version'], {
      encoding: 'utf8',
      timeout: EXEC_TIMEOUT_MS,
      windowsHide: true
    }).toLowerCase();
    const compilerSignatures = ['gcc', 'g++', 'clang', 'mingw', 'apple llvm'];
    if (!compilerSignatures.some((sig) => output.includes(sig))) return false;
  } catch (e) {
    return false;
  }

  if (!isValidCStandard(config.get('C_Cpp.default.cStandard'))) return false;
  if (!isValidCppStandard(config.get('C_Cpp.default.cppStandard'))) return false;

  const expectedMode = intelliSenseModeFor(
    process.platform === 'win32',
    process.platform === 'darwin',
    detectTargetArch(compilerPath)
  );
  if (!intelliSenseModeIsCurrent(config.get('C_Cpp.default.intelliSenseMode'), expectedMode)) return false;

  return true;
}

module.exports = {
  wireGlobalVscode,
  isGloballyWired,
  intelliSenseModeFor,
  isValidIntelliSenseMode,
  archFromTriple,
  detectTargetArch
};
