'use strict';
const { execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { KNOWN_INSTALL_LOCATIONS, INCOMPLETE_MARKER } = require('./config');

const COMPILER_CANDIDATES = process.platform === 'darwin' ? ['clang++', 'g++'] : ['g++'];
const BINARY_SUFFIX = process.platform === 'win32' ? '.exe' : '';
const EXEC_TIMEOUT_MS = 5000;
const COMPILER_SIGNATURES = ['gcc', 'g++', 'clang', 'mingw', 'apple llvm'];

function looksLikeCompiler(output) {
  const lower = output.toLowerCase();
  return COMPILER_SIGNATURES.some((sig) => lower.includes(sig));
}

function findOnPath() {
  for (const binary of COMPILER_CANDIDATES) {
    try {
      const out = execSync(`${binary} --version`, {
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: EXEC_TIMEOUT_MS,
        windowsHide: true
      }).toString();
      if (!looksLikeCompiler(out)) continue;
      return { version: out.split('\n')[0].trim(), binary };
    } catch (e) {
      // not on PATH, or not a working compiler — try the next candidate
    }
  }
  return null;
}

// A folder Setify itself was still extracting into (see INCOMPLETE_MARKER) is not a compiler yet.
function isIncompleteInstall(binDir) {
  try {
    return fs.existsSync(path.join(path.dirname(binDir), INCOMPLETE_MARKER));
  } catch (e) {
    return false;
  }
}

function scanKnownLocations() {
  const found = [];
  for (const dir of KNOWN_INSTALL_LOCATIONS) {
    if (isIncompleteInstall(dir)) continue;
    for (const binary of COMPILER_CANDIDATES) {
      const binPath = path.join(dir, binary + BINARY_SUFFIX);
      if (!fs.existsSync(binPath)) continue;

      try {
        const out = execFileSync(binPath, ['--version'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: EXEC_TIMEOUT_MS,
          windowsHide: true
        });
        if (!looksLikeCompiler(out)) continue;
        found.push({ dir, version: out.split('\n')[0].trim(), binary });
        break;
      } catch (e) {
        // exists but does not run (broken or half-installed) — ignore it
      }
    }
  }
  return found;
}

function findCompiler() {
  const onPath = findOnPath();
  const others = scanKnownLocations();
  return { onPath, others };
}

// Folder a command on PATH lives in, or null. Uses `where` (Windows) / `which` (macOS, Linux) and,
// if that tool is missing or fails (minimal Linux images often have no `which`), walks PATH itself.
function resolveBinaryDir(binary) {
  const isWin = process.platform === 'win32';
  try {
    const out = execFileSync(isWin ? 'where' : 'which', [binary], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: EXEC_TIMEOUT_MS,
      windowsHide: true
    });
    const first = out.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    if (first) return path.dirname(first);
  } catch (e) {
    // fall through to the manual PATH walk
  }

  const suffixes = isWin ? ['.exe', '.cmd', '.bat', ''] : [''];
  const dirs = (process.env.PATH || '')
    .split(path.delimiter)
    .map((dir) => dir.trim().replace(/^"+|"+$/g, ''))
    .filter(Boolean);
  for (const dir of dirs) {
    for (const suffix of suffixes) {
      try {
        if (fs.statSync(path.join(dir, binary + suffix)).isFile()) return dir;
      } catch (e) {
        // not in this folder
      }
    }
  }
  return null;
}

module.exports = {
  findOnPath,
  scanKnownLocations,
  findCompiler,
  resolveBinaryDir,
  looksLikeCompiler,
  isIncompleteInstall,
  COMPILER_CANDIDATES,
  EXEC_TIMEOUT_MS
};
