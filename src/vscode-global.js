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

function isValidIntelliSenseMode(v) {
  const parsed = parseIntelliSenseMode(v);
  return Boolean(parsed) && parsed.os === currentOsPrefix();
}

function archFromTriple(triple) {
  const t = String(triple || '').trim().toLowerCase();
  if (/^(x86_64|amd64|x64)/.test(t)) return 'x64';
  if (/^(aarch64|arm64)/.test(t)) return 'arm64';
  if (/^(i[3-6]86|x86)/.test(t)) return 'x86';
  if (/^arm/.test(t)) return 'arm';
  return null;
}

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

function intelliSenseModeIsCurrent(value, expected) {
  const have = parseIntelliSenseMode(value);
  const want = parseIntelliSenseMode(expected);
  return Boolean(have && want) && have.os === want.os && have.arch === want.arch;
}

async function ensureTerminalPath(binDir, target, log) {
  const key = 'terminal.integrated.env.windows';
  const dir = path.win32.normalize(binDir).replace(/[\\/]+$/, '');
  const config = vscode.workspace.getConfiguration();
  const inspected = config.inspect(key);
  const current = inspected && inspected.globalValue && typeof inspected.globalValue === 'object' ? inspected.globalValue : {};

  const pathKey = Object.keys(current).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const existing = typeof current[pathKey] === 'string' ? current[pathKey] : null;
  const norm = (p) => p.trim().replace(/[\\/]+$/, '').toLowerCase();
  const first = `${dir};\${env:PATH}`;

  if (existing !== null && existing === `\${env:PATH};${dir}`) {
    await config.update(key, { ...current, [pathKey]: first }, target);
    if (typeof log === 'function') log('Moved the compiler folder to the front of VS Code\'s terminal PATH — open a new terminal.');
    return;
  }

  const alreadyThere = (existing || '').split(';').some((p) => p.trim() && norm(p) === dir.toLowerCase());
  if (alreadyThere) return;

  const newValue = existing ? `${dir};${existing.replace(/^[;\s]+/, '')}` : first;
  await config.update(key, { ...current, [pathKey]: newValue }, target);
  if (typeof log === 'function') {
    log('Added the compiler folder to VS Code\'s terminal PATH — open a new terminal to use g++ there right away.');
  }
}

async function repairTerminalPathOrder(log) {
  if (process.platform !== 'win32') return false;
  try {
    const key = 'terminal.integrated.env.windows';
    const config = vscode.workspace.getConfiguration();
    const inspected = config.inspect(key);
    const current = inspected && inspected.globalValue && typeof inspected.globalValue === 'object' ? inspected.globalValue : null;
    if (!current) return false;

    const pathKey = Object.keys(current).find((k) => k.toLowerCase() === 'path');
    const value = pathKey && typeof current[pathKey] === 'string' ? current[pathKey] : null;
    const match = value ? /^\$\{env:PATH\};(.+)$/.exec(value) : null;
    if (!match || match[1].includes(';') || !fs.existsSync(path.join(match[1], 'g++.exe'))) return false;

    await config.update(key, { ...current, [pathKey]: `${match[1]};\${env:PATH}` }, vscode.ConfigurationTarget.Global);
    if (typeof log === 'function') {
      log('Moved the compiler folder to the front of VS Code\'s terminal PATH (its runtime DLLs must be found first) — open a new terminal.');
    }
    return true;
  } catch (e) {
    return false;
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
  repairTerminalPathOrder,
  isGloballyWired,
  intelliSenseModeFor,
  isValidIntelliSenseMode,
  archFromTriple,
  detectTargetArch
};