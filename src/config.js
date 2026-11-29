'use strict';
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// ── Windows: MinGW-w64 download/install ──────────────────────────────────────
// WinLibs publishes a new release every few weeks. Two independently-tagged
// releases are kept here: if the primary one is ever removed or renamed, setup
// automatically uses the second instead of failing. Swap either link for a
// fresh "Win64 Zip archive" link from https://winlibs.com/ when it goes stale.
const MINGW_ZIP_URL =
  'https://github.com/brechtsanders/winlibs_mingw/releases/download/16.1.0posix-14.0.0-ucrt-r2/winlibs-x86_64-posix-seh-gcc-16.1.0-mingw-w64ucrt-14.0.0-r2.zip';
const MINGW_ZIP_URL_FALLBACK =
  'https://github.com/brechtsanders/winlibs_mingw/releases/download/16.2.0posix-14.0.0-ucrt-r2/winlibs-x86_64-posix-seh-gcc-16.2.0-mingw-w64ucrt-14.0.0-r2.zip';

// Primary: straight on C:\ so it is a real global install. Some locked-down
// machines do not allow writing to the drive root without admin rights — then
// C:\Users\Public is used instead (still global, no elevation needed).
const PRIMARY_INSTALL_DIR = 'C:\\mingw64';
const FALLBACK_INSTALL_DIR = 'C:\\Users\\Public\\mingw64';

// Written into the install folder before extraction starts and removed once it
// has fully finished. If VS Code is closed (or the PC loses power) mid-extract,
// the half-extracted folder is recognised as incomplete instead of being
// mistaken for a working compiler.
const INCOMPLETE_MARKER = '.setify-incomplete';

// The temp file name is derived from the exact URL being downloaded, so a
// partial file from one release can never be "resumed" onto another release.
function zipTmpPathFor(url) {
  const hash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 10);
  return path.join(os.tmpdir(), `setify-cpp-download-${hash}.zip`);
}
const ZIP_TMP_PATH = zipTmpPathFor(MINGW_ZIP_URL);

const KNOWN_INSTALL_LOCATIONS =
  process.platform === 'darwin'
    ? [
        '/usr/bin', // Xcode Command Line Tools
        '/usr/local/bin', // Homebrew (Intel Macs)
        '/opt/homebrew/bin' // Homebrew (Apple Silicon)
      ]
    : process.platform === 'linux'
    ? ['/usr/bin', '/usr/local/bin']
    : [
        path.join(PRIMARY_INSTALL_DIR, 'bin'),
        path.join(FALLBACK_INSTALL_DIR, 'bin'),
        'C:\\MinGW\\bin',
        'C:\\msys64\\mingw64\\bin',
        'C:\\msys64\\ucrt64\\bin',
        'C:\\TDM-GCC-64\\bin',
        'C:\\Strawberry\\c\\bin',
        'C:\\ProgramData\\chocolatey\\lib\\mingw\\tools\\install\\mingw64\\bin',
        path.join(os.homedir(), 'scoop', 'apps', 'mingw', 'current', 'bin'),
        path.join(os.homedir(), 'scoop', 'apps', 'gcc', 'current', 'bin')
      ];

module.exports = {
  MINGW_ZIP_URL,
  MINGW_ZIP_URL_FALLBACK,
  PRIMARY_INSTALL_DIR,
  FALLBACK_INSTALL_DIR,
  INCOMPLETE_MARKER,
  ZIP_TMP_PATH,
  zipTmpPathFor,
  KNOWN_INSTALL_LOCATIONS
};
