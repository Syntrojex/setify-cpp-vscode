'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_LOCK_PATH = path.join(os.tmpdir(), 'setify-cpp-install.lock');

// True unless we can prove the process is gone. Unknown/invalid pids count as alive,
// so the (heartbeat based) age check stays the only judge in that case.
function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// Cross-window install lock (a small file in the temp folder).
//
// While a window holds the lock it "touches" the file every few seconds (a heartbeat).
// A lock is only treated as abandoned when its owner process no longer exists, or when
// the heartbeat has stopped for `staleMs`. So:
//   - a crashed or killed VS Code is recovered within seconds (dead pid) or ~90 s (worst case),
//   - a genuinely slow install is never "stolen", however long the download takes.
class InstallLock {
  constructor(options = {}) {
    this.path = options.path || DEFAULT_LOCK_PATH;
    this.staleMs = options.staleMs !== undefined ? options.staleMs : 90 * 1000;
    this.heartbeatMs = options.heartbeatMs !== undefined ? options.heartbeatMs : 15 * 1000;
    this.token = null;
    this.timer = null;
  }

  _readInfo() {
    let raw;
    try {
      raw = fs.readFileSync(this.path, 'utf8');
    } catch (e) {
      return null;
    }
    try {
      const info = JSON.parse(raw);
      if (info && typeof info === 'object') return info;
    } catch (e) {
      // older Setify versions wrote just the pid
    }
    const pid = parseInt(raw, 10);
    return { pid: Number.isFinite(pid) ? pid : null, token: raw.trim() };
  }

  _isStale(info, mtimeMs) {
    if (Date.now() - mtimeMs > this.staleMs) return true;
    if (info && info.pid && info.pid !== process.pid && !isProcessAlive(info.pid)) return true;
    return false;
  }

  // Returns true if this instance now holds the lock.
  tryAcquire() {
    const token = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.writeFileSync(this.path, JSON.stringify({ pid: process.pid, token, startedAt: Date.now() }), { flag: 'wx' });
        this.token = token;
        this._startHeartbeat();
        return true;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }

      let stat;
      let info;
      try {
        stat = fs.statSync(this.path);
        info = this._readInfo();
      } catch (e) {
        continue; // it disappeared between the two calls — just try again
      }
      if (!this._isStale(info, stat.mtimeMs)) return false;

      // Abandoned. Re-read first so we never delete a lock somebody created a moment ago.
      const again = this._readInfo();
      if (!again || (info && again.token !== info.token)) continue;
      try {
        fs.unlinkSync(this.path);
      } catch (e) {
        if (e.code !== 'ENOENT') return false;
      }
    }
    return false;
  }

  holds() {
    const info = this._readInfo();
    return Boolean(this.token && info && info.token === this.token);
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    if (!(this.heartbeatMs > 0)) return;
    this.timer = setInterval(() => {
      try {
        if (!this.holds()) return; // lost it — never resurrect somebody else's lock
        const now = new Date();
        fs.utimesSync(this.path, now, now);
      } catch (e) {
        // a missed beat is fine, the next one will retry
      }
    }, this.heartbeatMs);
    if (this.timer.unref) this.timer.unref();
  }

  _stopHeartbeat() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  release() {
    this._stopHeartbeat();
    if (!this.token) return;
    try {
      if (this.holds()) fs.unlinkSync(this.path);
    } catch (e) {
      // nothing useful to do
    }
    this.token = null;
  }

  // Polls until the lock is ours (true) or `maxWaitMs` passes (false).
  async waitAndAcquire({ maxWaitMs = 45 * 60 * 1000, pollMs = 2000, onWait } = {}) {
    const start = Date.now();
    let notified = false;
    while (Date.now() - start < maxWaitMs) {
      if (this.tryAcquire()) return true;
      if (!notified && typeof onWait === 'function') {
        notified = true;
        onWait();
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    return false;
  }
}

module.exports = { InstallLock, DEFAULT_LOCK_PATH, isProcessAlive };
