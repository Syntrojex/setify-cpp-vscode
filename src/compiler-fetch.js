'use strict';
const https = require('https');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const {
  MINGW_ZIP_URL,
  MINGW_ZIP_URL_FALLBACK,
  PRIMARY_INSTALL_DIR,
  FALLBACK_INSTALL_DIR,
  INCOMPLETE_MARKER,
  zipTmpPathFor
} = require('./config');
const { getProxy, TunnelAgent } = require('./proxy');
const { InstallLock } = require('./lock');

// Errors that mean "this route does not work at all" — retrying the same route is pointless.
const NO_RETRY_CODES = new Set(['ENOTFOUND', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN']);

// Expand-Archive has to write ~12,000 files (~1 GB); a slow disk plus antivirus can take a long time.
const EXTRACT_TIMEOUT_MS = 30 * 60 * 1000;
const POWERSHELL_DOWNLOAD_TIMEOUT_MS = 40 * 60 * 1000;
// A second window waits this long for the first one (which keeps its lock alive while it works).
const LOCK_WAIT_MAX_MS = 45 * 60 * 1000;
const COMPILER_EXE = 'g++.exe';

const REPORT_ISSUE_URL =
  'https://github.com/Syntrojex/setify-cpp-vscode/issues/new?title=MinGW%20download%20URL%20expired&body=The%20MinGW-w64%20download%20links%20in%20config.js%20appear%20to%20be%20dead%20(the%20upstream%20WinLibs%20releases%20may%20have%20moved%20or%20been%20removed).%20Please%20update%20MINGW_ZIP_URL.';

function tidy(message) {
  return String(message).replace(/[.\s]+$/, '');
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function removeQuietly(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch (e) {
    // nothing useful to do
  }
}

// HEAD request: the final status code and (from the last response after redirects) the file size.
// Never rejects — a failed or timed-out probe is reported as { status: null } and treated as "unknown".
function probeUrl(url, agent, redirectsLeft = 5) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const unknown = { status: null, contentLength: 0 };

    let req;
    try {
      req = https.request(url, { method: 'HEAD', agent }, (res) => {
        res.resume();
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          done(probeUrl(new URL(res.headers.location, url).toString(), agent, redirectsLeft - 1));
          return;
        }
        done({
          status: res.statusCode,
          contentLength: parseInt(res.headers['content-length'] || '0', 10) || 0
        });
      });
    } catch (e) {
      done(unknown);
      return;
    }
    req.on('error', () => done(unknown));
    req.setTimeout(10000, () => {
      req.destroy();
      done(unknown);
    });
    req.end();
  });
}

function checkUrlStatus(url, agent, redirectsLeft = 5) {
  return probeUrl(url, agent, redirectsLeft).then((result) => result.status);
}

// `onProgress({ percent, receivedBytes, totalBytes })` is called whenever the percentage changes
// (or every ~4 MB when the server does not announce a size, then `percent` is null).
function download(url, destPath, agent, onProgress) {
  return new Promise((resolve, reject) => {
    let existingBytes = 0;
    try {
      existingBytes = fs.statSync(destPath).size;
    } catch (e) {
      existingBytes = 0;
    }

    let receivedBytes = existingBytes;
    let totalBytes = 0;
    let lastPercent = -1;
    let lastReported = 0;

    const report = () => {
      if (typeof onProgress !== 'function') return;
      if (totalBytes > 0) {
        const percent = Math.min(100, Math.max(0, Math.floor((receivedBytes / totalBytes) * 100)));
        if (percent !== lastPercent) {
          lastPercent = percent;
          onProgress({ percent, receivedBytes, totalBytes });
        }
      } else if (receivedBytes - lastReported >= 4 * 1024 * 1024) {
        lastReported = receivedBytes;
        onProgress({ percent: null, receivedBytes, totalBytes: 0 });
      }
    };

    const request = (currentUrl, resumeFrom, redirectsLeft = 5) => {
      const headers = resumeFrom > 0 ? { Range: `bytes=${resumeFrom}-` } : {};
      let file = null;
      let settled = false;

      const fail = (err) => {
        if (settled) return;
        settled = true;
        if (file) file.destroy();
        if (err && NO_RETRY_CODES.has(err.code)) err.noRetry = true;
        reject(err);
      };

      const req = https
        .get(currentUrl, { headers, agent }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) {
              const err = new Error('Too many redirects while downloading.');
              err.noRetry = true;
              fail(err);
              return;
            }
            request(new URL(res.headers.location, currentUrl).toString(), resumeFrom, redirectsLeft - 1);
            return;
          }

          if (res.statusCode === 206) {
            const match = /\/(\d+)\s*$/.exec(res.headers['content-range'] || '');
            totalBytes = match ? parseInt(match[1], 10) : resumeFrom + parseInt(res.headers['content-length'] || '0', 10);
            file = fs.createWriteStream(destPath, { flags: 'a' });
          } else if (res.statusCode === 200) {
            // Fresh download — or the server ignored our Range request and is sending everything again.
            receivedBytes = 0;
            totalBytes = parseInt(res.headers['content-length'] || '0', 10);
            file = fs.createWriteStream(destPath, { flags: 'w' });
          } else if (res.statusCode === 416 && resumeFrom > 0) {
            // The partial file is not usable (already complete, or bigger than the real file): start over.
            // If the delete fails the fresh request below truncates the file anyway.
            res.resume();
            fs.unlink(destPath, () => request(url, 0, 5));
            return;
          } else {
            res.resume();
            const err = new Error(`Download failed with status code ${res.statusCode}`);
            err.httpStatus = res.statusCode;
            if (res.statusCode === 404 || res.statusCode === 410) err.noRetry = true;
            fail(err);
            return;
          }

          res.on('error', fail);
          res.on('aborted', () => {
            const err = new Error('The connection was closed before the download finished.');
            err.code = 'ECONNRESET';
            fail(err);
          });

          res.on('data', (chunk) => {
            receivedBytes += chunk.length;
            report();
          });

          res.pipe(file);

          file.on('error', fail);
          file.on('finish', () => {
            file.close(() => {
              if (settled) return;
              // A server that hangs up early without an error must not count as "done" — fail so it resumes.
              if (totalBytes > 0 && receivedBytes < totalBytes) {
                const err = new Error(`The connection was closed early (${receivedBytes} of ${totalBytes} bytes received).`);
                err.code = 'ECONNRESET';
                fail(err);
                return;
              }
              settled = true;
              resolve({ receivedBytes, totalBytes });
            });
          });
        })
        .on('error', fail);

      req.setTimeout(30000, () => {
        req.destroy(new Error('Download timed out — no response from the server for 30 seconds.'));
      });
    };

    request(url, existingBytes);
  });
}

async function downloadWithRetries(url, destPath, attempts = 3, onRetry, agent, onProgress) {
  let lastError;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await download(url, destPath, agent, onProgress);
    } catch (e) {
      lastError = e;
      if (e && e.noRetry) break;
      if (i < attempts) {
        if (typeof onRetry === 'function') onRetry(i, attempts, e);
        await delay(3000);
      }
    }
  }
  throw lastError;
}

// PowerShell reports errors as plain text, or (with -EncodedCommand) sometimes as a CLIXML blob.
function cleanPsError(stderr) {
  const text = String(stderr || '');
  if (/CLIXML/.test(text)) {
    const parts = [];
    const re = /<S S="Error">([\s\S]*?)<\/S>/g;
    let m;
    while ((m = re.exec(text))) {
      parts.push(
        m[1]
          .replace(/_x000D__x000A_/g, ' ')
          .replace(/_x[0-9A-Fa-f]{4}_/g, ' ')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, '&')
      );
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) || ''
  );
}

// Runs a PowerShell script (values are passed through environment variables, so paths and URLs
// never need quoting). Rejects with a readable message on a non-zero exit, a signal, or a timeout.
function runPowerShell(script, extraEnv, { timeoutMs, timeoutMessage }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };

    const ps = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
        env: Object.assign({}, process.env, extraEnv)
      }
    );

    let stderr = '';
    ps.stderr.on('data', (chunk) => {
      if (stderr.length < 4000) stderr += chunk.toString();
    });

    timer = setTimeout(() => {
      try {
        ps.kill();
      } catch (e) {
        // already gone
      }
      finish(new Error(timeoutMessage));
    }, timeoutMs);

    ps.on('error', (e) => finish(e));
    ps.on('close', (code, signal) => {
      if (code === 0) {
        finish();
        return;
      }
      const reason = cleanPsError(stderr);
      if (signal) finish(new Error(`it was terminated by signal ${signal}${reason ? `: ${reason}` : ''}`));
      else finish(new Error(reason || `exit code ${code}`));
    });
  });
}

// Last resort for locked-down networks: let Windows itself do the download. .NET's WebClient follows the
// system proxy settings (including auto-config scripts), signs in to corporate proxies with the current
// Windows account, and trusts certificates from the Windows store (needed behind TLS-inspecting proxies).
// It cannot resume, so it writes to a separate file: a partial download from the normal route is kept
// (and resumed next time) if this route fails too. Progress is reported in MB by watching that file grow.
async function downloadViaPowerShell(url, destPath, onProgress) {
  const staging = `${destPath}.winnet`;
  removeQuietly(staging);

  const script = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    "  $ProgressPreference = 'SilentlyContinue'",
    '  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}',
    '  $proxy = [System.Net.WebRequest]::GetSystemWebProxy()',
    '  $proxy.Credentials = [System.Net.CredentialCache]::DefaultCredentials',
    '  $client = New-Object System.Net.WebClient',
    '  $client.Proxy = $proxy',
    '  $client.DownloadFile($env:SETIFY_URL, $env:SETIFY_DEST)',
    '  exit 0',
    '} catch {',
    '  $e = $_.Exception',
    '  while ($e.InnerException) { $e = $e.InnerException }',
    '  [Console]::Error.WriteLine($e.Message)',
    '  exit 1',
    '}'
  ].join('\n');

  let watcher = null;
  if (typeof onProgress === 'function') {
    watcher = setInterval(() => {
      try {
        onProgress({ percent: null, receivedBytes: fs.statSync(staging).size, totalBytes: 0 });
      } catch (e) {
        // file not created yet
      }
    }, 3000);
    if (watcher.unref) watcher.unref();
  }

  try {
    await runPowerShell(script, { SETIFY_URL: url, SETIFY_DEST: staging }, {
      timeoutMs: POWERSHELL_DOWNLOAD_TIMEOUT_MS,
      timeoutMessage: 'the Windows download took longer than 40 minutes'
    });
    const size = fs.statSync(staging).size;
    removeQuietly(destPath);
    fs.renameSync(staging, destPath);
    return { receivedBytes: size, totalBytes: 0 };
  } catch (e) {
    removeQuietly(staging);
    throw e;
  } finally {
    if (watcher) clearInterval(watcher);
  }
}

// A zip ends with an "end of central directory" record (PK\5\6). A download that was cut off
// has no such record, whatever its first bytes look like.
function hasZipEndRecord(fd, size) {
  const len = Math.min(size, 22 + 65535);
  if (len < 22) return false;
  const buf = Buffer.alloc(len);
  fs.readSync(fd, buf, 0, len, size - len);
  for (let i = len - 22; i >= 0; i--) {
    if (buf[i] !== 0x50 || buf[i + 1] !== 0x4b || buf[i + 2] !== 0x05 || buf[i + 3] !== 0x06) continue;
    const commentLen = buf.readUInt16LE(i + 20);
    if (i + 22 + commentLen > len) continue; // the comment would run past the end of the file
    const cdSize = buf.readUInt32LE(i + 12);
    const cdOffset = buf.readUInt32LE(i + 16);
    const isZip64 = cdSize === 0xffffffff || cdOffset === 0xffffffff;
    if (!isZip64 && cdOffset + cdSize > size) continue; // the directory would be beyond the file: truncated
    return true;
  }
  return false;
}

function integrityError(message, reason) {
  const err = new Error(message);
  err.reason = reason; // 'incomplete' (resumable) or 'corrupt' (start over)
  return err;
}

// `expectedSize` may be 0/unknown (e.g. after the Windows download route): the zip's own structure
// is checked in every case, so a truncated file can never slip through.
function verifyZipIntegrity(filePath, expectedSize) {
  const actualSize = fs.statSync(filePath).size;
  if (expectedSize && actualSize < expectedSize) {
    throw integrityError(`Downloaded file is incomplete (expected ${expectedSize} bytes, got ${actualSize}).`, 'incomplete');
  }
  if (expectedSize && actualSize > expectedSize) {
    throw integrityError(`Downloaded file is larger than expected (expected ${expectedSize} bytes, got ${actualSize}).`, 'corrupt');
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.alloc(4);
    fs.readSync(fd, head, 0, 4, 0);
    if (!(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) {
      throw integrityError('Downloaded file is not a valid zip archive.', 'corrupt');
    }
    if (!hasZipEndRecord(fd, actualSize)) {
      throw integrityError(
        expectedSize ? 'Downloaded zip is damaged (its end record is missing).' : 'Downloaded file is incomplete (the zip is cut off).',
        expectedSize ? 'corrupt' : 'incomplete'
      );
    }
  } finally {
    fs.closeSync(fd);
  }
}

function isCompleteZip(filePath, expectedSize) {
  try {
    verifyZipIntegrity(filePath, expectedSize);
    return true;
  } catch (e) {
    return false;
  }
}

function extractZip(zipPath, destDir, { onTick, timeoutMs = EXTRACT_TIMEOUT_MS } = {}) {
  fs.mkdirSync(destDir, { recursive: true });

  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    'try {',
    '  Expand-Archive -LiteralPath $env:SETIFY_ZIP -DestinationPath $env:SETIFY_DEST -Force',
    '  exit 0',
    '} catch {',
    '  $e = $_.Exception',
    '  while ($e.InnerException) { $e = $e.InnerException }',
    '  [Console]::Error.WriteLine($e.Message)',
    '  exit 1',
    '}'
  ].join('\n');

  let ticker = null;
  if (typeof onTick === 'function') {
    let minutes = 0;
    ticker = setInterval(() => onTick(++minutes), 60 * 1000);
    if (ticker.unref) ticker.unref();
  }

  return runPowerShell(script, { SETIFY_ZIP: zipPath, SETIFY_DEST: destDir }, {
    timeoutMs,
    timeoutMessage: `it did not finish within ${Math.round(timeoutMs / 60000)} minutes (a slow disk or antivirus scanning the files can cause this)`
  })
    .catch((e) => {
      throw new Error(`Extraction failed: ${e.message}`);
    })
    .finally(() => {
      if (ticker) clearInterval(ticker);
    });
}

function flattenIfNested(destDir) {
  const nested = path.join(destDir, 'mingw64');
  if (fs.existsSync(nested) && fs.statSync(nested).isDirectory()) {
    for (const item of fs.readdirSync(nested)) {
      const src = path.join(nested, item);
      const dest = path.join(destDir, item);
      if (fs.existsSync(dest)) {
        fs.rmSync(dest, { recursive: true, force: true });
      }
      fs.renameSync(src, dest);
    }
    fs.rmdirSync(nested);
  }
}

// Writable means: the folder can be created/written AND an existing compiler in it is not locked
// by a running process (a debug session, a terminal) — otherwise the extraction would fail halfway.
function canWriteTo(dir, exeName = COMPILER_EXE) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.set-cpp-write-test');
    fs.writeFileSync(probe, 'x');
    fs.unlinkSync(probe);
  } catch (e) {
    return false;
  }

  const existingBin = path.join(dir, 'bin', exeName);
  if (fs.existsSync(existingBin)) {
    try {
      const fd = fs.openSync(existingBin, 'r+');
      fs.closeSync(fd);
    } catch (e) {
      return false; // locked by a running process
    }
  }
  return true;
}

// A finished install: the compiler exists and the "still extracting" marker is gone.
function isInstallComplete(dir, exeName = COMPILER_EXE) {
  return fs.existsSync(path.join(dir, 'bin', exeName)) && !fs.existsSync(path.join(dir, INCOMPLETE_MARKER));
}

// Downloads one release (direct route, then Windows' own network route) and checks it is a whole zip.
// Throws an error with `permanent: true` when the server says the link is gone (404/410).
async function fetchZip(url, tmp, { agent, onRetry, onProgress, note, expectedSize }) {
  let totalBytes = 0;
  try {
    ({ totalBytes } = await downloadWithRetries(url, tmp, 3, onRetry, agent, onProgress));
  } catch (firstError) {
    if (firstError && (firstError.httpStatus === 404 || firstError.httpStatus === 410)) {
      const gone = new Error(`server responded ${firstError.httpStatus}`);
      gone.permanent = true;
      throw gone;
    }
    note(
      `Direct download did not work (${tidy(firstError.message)}). Trying again through Windows' own network and proxy settings — only the size downloaded so far is shown this time, please wait...`
    );
    try {
      await downloadViaPowerShell(url, tmp, onProgress);
    } catch (secondError) {
      throw new Error(
        `Could not download the compiler (${tidy(firstError.message)}; Windows network settings: ${tidy(secondError.message)}). ` +
          `If this PC is behind a proxy that needs a login, add it in VS Code settings as "http.proxy": "http://user:password@host:port" ` +
          `(special characters in the password must be percent-encoded, for example @ as %40). ` +
          `Otherwise install MinGW-w64 yourself so that ${path.join(PRIMARY_INSTALL_DIR, 'bin', COMPILER_EXE)} exists, ` +
          `then run "Setify C++: Setup C++ Compiler".`
      );
    }
  }

  // Two independent sources for the real size (the download's own headers and the HEAD request). If they
  // disagree, the larger one is the truth: a response that was cut short can only ever report too little.
  let expected = Math.max(totalBytes, expectedSize);
  try {
    verifyZipIntegrity(tmp, expected);
  } catch (firstCheck) {
    // One automatic repair: resume a cut-off file / fetch again after discarding a damaged one.
    if (firstCheck.reason === 'corrupt') removeQuietly(tmp);
    note(`The download did not pass the integrity check (${tidy(firstCheck.message)}) — trying once more...`);
    try {
      const again = await downloadWithRetries(url, tmp, 3, onRetry, agent, onProgress);
      expected = Math.max(again.totalBytes, expectedSize);
      verifyZipIntegrity(tmp, expected);
    } catch (secondCheck) {
      if (secondCheck.reason === 'corrupt') removeQuietly(tmp);
      throw firstCheck;
    }
  }
  return { expectedSize: expected };
}

// `hooks`: onFallback(dir), onRetry(attempt, total, err), onExtract(dir), onNote(text), onProgress(info).
// `options` exists for tests (urls, folders, lock, proxy); the defaults are the real configuration.
async function downloadAndInstall(hooks = {}, options = {}) {
  const { onFallback, onRetry, onExtract, onNote, onProgress } = hooks;
  const note = typeof onNote === 'function' ? onNote : () => {};
  const urls = options.urls || [MINGW_ZIP_URL, MINGW_ZIP_URL_FALLBACK].filter(Boolean);
  const primaryDir = options.primaryDir || PRIMARY_INSTALL_DIR;
  const fallbackDir = options.fallbackDir || FALLBACK_INSTALL_DIR;
  const tmpPathFor = options.tmpPathFor || zipTmpPathFor;
  const exeName = options.compilerExe || COMPILER_EXE;
  const lock = options.lock || new InstallLock();
  const lockWaitMs = options.lockWaitMs !== undefined ? options.lockWaitMs : LOCK_WAIT_MAX_MS;
  const lockPollMs = options.lockPollMs !== undefined ? options.lockPollMs : 2000;

  if (!lock.tryAcquire()) {
    note('Another VS Code window is already installing the compiler — waiting for it to finish...');
    const acquired = await lock.waitAndAcquire({ maxWaitMs: lockWaitMs, pollMs: lockPollMs });
    // Most likely the other window finished the job: use its result instead of installing again.
    const finished = [primaryDir, fallbackDir].find((dir) => isInstallComplete(dir, exeName));
    if (finished) {
      if (acquired) lock.release();
      return finished;
    }
    if (!acquired) {
      throw new Error(
        `Another Setify C++ install seems to be stuck. If this keeps happening, delete this file and try again: ${lock.path}`
      );
    }
  }

  try {
    const proxy = options.proxy !== undefined ? options.proxy : getProxy(new URL(urls[0]).hostname, note);
    const agent = proxy ? new TunnelAgent(proxy) : undefined;
    if (proxy) note(`Using the proxy ${proxy.host}:${proxy.port} from your settings for the download.`);

    let zipPath = null;
    const gone = [];
    for (const url of urls) {
      const isLast = url === urls[urls.length - 1];
      const probe = await probeUrl(url, agent);
      if (probe.status === 404 || probe.status === 410) {
        gone.push(`${path.basename(new URL(url).pathname)} (HTTP ${probe.status})`);
        note(`A download link is no longer available (server responded ${probe.status})${isLast ? '' : ' — trying the backup link'}.`);
        continue;
      }

      const tmp = tmpPathFor(url);
      if (isCompleteZip(tmp, probe.contentLength)) {
        note('Found a complete download from an earlier attempt — skipping the download.');
        zipPath = tmp;
        break;
      }

      try {
        await fetchZip(url, tmp, { agent, onRetry, onProgress, note, expectedSize: probe.contentLength });
        zipPath = tmp;
        break;
      } catch (e) {
        if (e && e.permanent) {
          gone.push(`${path.basename(new URL(url).pathname)} (${e.message})`);
          note(`A download link is no longer available (${e.message})${isLast ? '' : ' — trying the backup link'}.`);
          continue;
        }
        throw e;
      }
    }

    if (!zipPath) {
      throw new Error(
        `The MinGW download links are no longer available: ${gone.join(', ')}. ` +
          `This means the upstream WinLibs release moved and Setify C++ needs an update. ` +
          `Please report this: ${REPORT_ISSUE_URL}`
      );
    }

    let targetDir = primaryDir;
    if (!canWriteTo(primaryDir, exeName)) {
      targetDir = fallbackDir;
      if (!canWriteTo(fallbackDir, exeName)) {
        throw new Error(
          `Setify C++ cannot write to ${primaryDir} or ${fallbackDir}. If a compiler from an earlier install is running ` +
            `(a debug session, a terminal), close it and run "Setify C++: Setup C++ Compiler" again.`
        );
      }
      if (typeof onFallback === 'function') onFallback(targetDir);
    }

    if (typeof onExtract === 'function') onExtract(targetDir);
    fs.mkdirSync(targetDir, { recursive: true });
    const marker = path.join(targetDir, INCOMPLETE_MARKER);
    fs.writeFileSync(marker, 'Setify C++ is extracting the compiler here. Safe to delete if no install is running.\n');
    await extractZip(zipPath, targetDir, { onTick: (minutes) => note(`Still extracting... (${minutes} min)`) });
    flattenIfNested(targetDir);
    removeQuietly(marker);
    removeQuietly(zipPath); // best effort — an antivirus scan holding the file must not fail a finished install
    return targetDir;
  } finally {
    lock.release();
  }
}

module.exports = {
  download,
  downloadWithRetries,
  downloadViaPowerShell,
  probeUrl,
  checkUrlStatus,
  verifyZipIntegrity,
  isCompleteZip,
  extractZip,
  flattenIfNested,
  canWriteTo,
  isInstallComplete,
  downloadAndInstall
};
