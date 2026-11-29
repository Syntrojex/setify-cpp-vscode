'use strict';
const { execFileSync } = require('child_process');

function firstLine(text) {
  return String(text || '').trim().split(/\r?\n/)[0];
}

// Runs a short PowerShell command without flashing a console window, and keeps
// PowerShell's own error text (execution policy, access denied, ...) in the message.
function runPowerShell(command, timeout) {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (e) {
    const detail = firstLine(e.stderr);
    throw new Error(detail ? `${firstLine(e.message)} — ${detail}` : e.message);
  }
}

function getUserPath() {
  return runPowerShell("[Environment]::GetEnvironmentVariable('Path', 'User')", 8000).trim();
}

function setUserPath(newPath) {
  runPowerShell(`[Environment]::SetEnvironmentVariable('Path', '${newPath.replace(/'/g, "''")}', 'User')`, 8000);
}

// "C:\Tools\bin", "c:\tools\bin\" and "\"C:\Tools\bin\"" are the same folder.
function normalizePathEntry(entry) {
  return String(entry)
    .trim()
    .replace(/^"+|"+$/g, '')
    .replace(/[\\/]+$/, '')
    .toLowerCase();
}

function addToUserPath(dir) {
  const currentPath = getUserPath();
  const target = normalizePathEntry(dir);
  const already = currentPath.split(';').some((p) => p.trim() && normalizePathEntry(p) === target);
  if (already) return false;

  const base = currentPath.replace(/[;\s]+$/, '');
  const newPath = base ? `${base};${dir}` : dir;
  setUserPath(newPath);
  process.env.PATH = `${process.env.PATH};${dir}`;
  return true;
}

module.exports = { addToUserPath, normalizePathEntry };
