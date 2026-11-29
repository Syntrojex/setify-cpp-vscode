'use strict';
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');

const CONNECT_TIMEOUT_MS = 30000;

// A raw "%" in a password (e.g. "pa%ss") is not valid percent-encoding and makes
// decodeURIComponent throw. Use the text as typed instead of crashing.
function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch (e) {
    return text;
  }
}

// Accepts "host:port", "http://host:port" or "http://user:pass@host:port".
// Only plain HTTP proxies (the common kind) are supported; SOCKS / HTTPS proxies return null.
function parseProxyUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;

  let url;
  try {
    url = new URL(text);
  } catch (e) {
    return null;
  }
  if (url.protocol !== 'http:' || !url.hostname) return null;

  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port ? Number(url.port) : 80,
    auth: url.username ? `${safeDecode(url.username)}:${safeDecode(url.password)}` : null
  };
}

// NO_PROXY / no_proxy support (environment variables only).
function isBypassed(host) {
  const list = process.env.NO_PROXY || process.env.no_proxy || '';
  const lowerHost = host.toLowerCase();
  return list
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) => {
      if (entry === '*') return true;
      const bare = entry.replace(/^\*?\./, '');
      return lowerHost === bare || lowerHost.endsWith(`.${bare}`);
    });
}

// Hides "user:password@" before a proxy address is shown in a message.
function redactProxy(raw) {
  return String(raw).replace(/\/\/[^/@\s]*@/, '//***@');
}

// VS Code's own "http.proxy" setting wins, then the usual environment variables.
// Never throws. `report` (optional) is told when a proxy is configured but cannot be used.
function getProxy(targetHost, report) {
  try {
    if (targetHost && isBypassed(targetHost)) return null;

    let raw = '';
    try {
      raw = require('vscode').workspace.getConfiguration('http').get('proxy') || '';
    } catch (e) {
      raw = '';
    }
    if (!raw) {
      const env = process.env;
      raw = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy || '';
    }
    if (!raw) return null;

    const parsed = parseProxyUrl(raw);
    if (!parsed && typeof report === 'function') {
      report(
        `The proxy setting "${redactProxy(raw)}" is not a plain HTTP proxy (https:// and socks proxies are not supported for this download) — trying without it.`
      );
    }
    return parsed;
  } catch (e) {
    return null;
  }
}

// An https.Agent that reaches the target through an HTTP proxy using CONNECT.
class TunnelAgent extends https.Agent {
  constructor(proxy) {
    super({ keepAlive: false });
    this.proxy = proxy;
  }

  createConnection(options, callback) {
    const targetHost = options.hostname || options.host;
    const targetPort = options.port || 443;

    let finished = false;
    const done = (err, socket) => {
      if (finished) return;
      finished = true;
      callback(err, socket);
    };
    const fail = (message, noRetry) => {
      const err = new Error(message);
      if (noRetry) err.noRetry = true;
      done(err);
    };

    const headers = { Host: `${targetHost}:${targetPort}` };
    if (this.proxy.auth) {
      headers['Proxy-Authorization'] = `Basic ${Buffer.from(this.proxy.auth).toString('base64')}`;
    }

    const req = http.request({
      host: this.proxy.host,
      port: this.proxy.port,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers,
      agent: false
    });

    req.setTimeout(CONNECT_TIMEOUT_MS, () => {
      req.destroy();
      fail(`Proxy ${this.proxy.host}:${this.proxy.port} did not answer within ${CONNECT_TIMEOUT_MS / 1000} seconds.`);
    });

    req.on('error', (e) => {
      const err = new Error(`Could not reach proxy ${this.proxy.host}:${this.proxy.port} (${e.message}).`);
      err.code = e.code;
      done(err);
    });

    req.on('connect', (res, socket) => {
      req.setTimeout(0);
      if (res.statusCode !== 200) {
        socket.destroy();
        const hint = res.statusCode === 407 ? ' — the proxy needs a username and password' : '';
        fail(`Proxy refused the connection (HTTP ${res.statusCode}${hint}).`, true);
        return;
      }

      // Pass on only the options that are actually set, so Node's own TLS defaults stay in charge.
      const tlsOptions = { socket };
      if (!net.isIP(targetHost)) tlsOptions.servername = targetHost;
      if (options.ca !== undefined) tlsOptions.ca = options.ca;
      if (options.rejectUnauthorized !== undefined) tlsOptions.rejectUnauthorized = options.rejectUnauthorized;
      const tlsSocket = tls.connect(tlsOptions);
      tlsSocket.once('secureConnect', () => done(null, tlsSocket));
      tlsSocket.once('error', (e) => done(e));
    });

    req.end();
  }
}

module.exports = { parseProxyUrl, getProxy, isBypassed, redactProxy, TunnelAgent };
