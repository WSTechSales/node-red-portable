'use strict';

const fs = require('fs');
const path = require('path');
const net = require('net');

const ID_RE = /^[a-z0-9-]+$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_LINE_BYTES = 64 * 1024;
const MAX_LOG_TEXT = 2000;

function clone(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(clone);
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (!FORBIDDEN_KEYS.has(k)) {
      out[k] = clone(v);
    }
  }
  return out;
}

function getPath(obj, pathStr) {
  if (!pathStr) return undefined;
  const parts = String(pathStr).split('.');
  let cur = obj;
  for (const part of parts) {
    if (
      cur === null ||
      typeof cur !== 'object' ||
      FORBIDDEN_KEYS.has(part) ||
      !Object.prototype.hasOwnProperty.call(cur, part)
    ) {
      return undefined;
    }
    cur = cur[part];
  }
  return cur;
}

function setPath(obj, pathStr, value) {
  const parts = String(pathStr).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (FORBIDDEN_KEYS.has(part)) return;
    if (
      !Object.prototype.hasOwnProperty.call(cur, part) ||
      cur[part] === null ||
      typeof cur[part] !== 'object' ||
      Array.isArray(cur[part])
    ) {
      cur[part] = {};
    }
    cur = cur[part];
  }
  const last = parts[parts.length - 1];
  if (!FORBIDDEN_KEYS.has(last)) {
    cur[last] = value;
  }
}

function expandGroups(str, match) {
  return String(str).replace(/\$(\d)/g, (_, idx) => {
    const n = Number(idx);
    return n >= 1 && n <= 9 && match && match[n] !== undefined ? match[n] : '';
  });
}

function validateProfile(obj, sourceName) {
  const prefix = sourceName ? `${sourceName}: ` : '';
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: `${prefix}profile must be an object` };
  }
  if (typeof obj.id !== 'string' || !ID_RE.test(obj.id)) {
    return {
      ok: false,
      error: `${prefix}invalid id "${obj.id}" (must match ^[a-z0-9-]+$)`
    };
  }
  if (!Number.isInteger(obj.port) || obj.port < 1 || obj.port > 65535) {
    return {
      ok: false,
      error: `${prefix}invalid port "${obj.port}" (must be integer 1-65535)`
    };
  }
  if (obj.rules !== undefined && !Array.isArray(obj.rules)) {
    return { ok: false, error: `${prefix}rules must be an array` };
  }
  const flags = obj.caseInsensitive !== false ? 'i' : '';
  const rules = obj.rules || [];
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      return { ok: false, error: `${prefix}rule[${i}] must be an object` };
    }
    if (typeof rule.match !== 'string') {
      return { ok: false, error: `${prefix}rule[${i}].match must be a string` };
    }
    try {
      new RegExp(rule.match, flags);
    } catch (err) {
      return {
        ok: false,
        error: `${prefix}rule[${i}] invalid regex "${rule.match}": ${err.message}`
      };
    }
  }
  return { ok: true, error: null };
}

function loadProfiles(dirs) {
  const profiles = new Map();
  const warnings = [];
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (!dir) continue;
    let entries;
    try {
      entries = fs.readdirSync(dir);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        continue;
      }
      warnings.push(`${dir}: ${err.message}`);
      continue;
    }
    const jsonFiles = entries.filter((name) => name.endsWith('.json')).sort();
    for (const file of jsonFiles) {
      const fullPath = path.join(dir, file);
      let parsed;
      try {
        const raw = fs.readFileSync(fullPath, 'utf8');
        parsed = JSON.parse(raw);
      } catch (err) {
        warnings.push(`${fullPath}: ${err.message}`);
        continue;
      }
      const res = validateProfile(parsed, fullPath);
      if (!res.ok) {
        warnings.push(res.error);
        continue;
      }
      profiles.set(parsed.id, parsed);
    }
  }
  return { profiles, warnings };
}

function createSimulator({ profile, host = '127.0.0.1', port, log }) {
  const bindHost = host || '127.0.0.1';
  const bindPort = port !== undefined ? port : profile.port;
  const lineEnding = profile.lineEnding !== undefined ? profile.lineEnding : '\r\n';
  const replyPrefix = profile.replyPrefix !== undefined ? profile.replyPrefix : '';
  const banner = Array.isArray(profile.banner) ? profile.banner : [];
  const login = profile.login && typeof profile.login === 'object' ? profile.login : null;
  const echo = Boolean(profile.echo);
  const minGapMs = Number(profile.minGapMs) || 0;
  const replyDelayMs = Number(profile.replyDelayMs) || 0;
  const blankLineBetween = Boolean(profile.blankLineBetween);
  const flags = profile.caseInsensitive !== false ? 'i' : '';
  const initialState = clone(
    profile.state && typeof profile.state === 'object' && !Array.isArray(profile.state)
      ? profile.state
      : {}
  );
  let state = clone(initialState);
  const unknownReply = Array.isArray(profile.unknownReply) ? profile.unknownReply : [];
  const compiledRules = (Array.isArray(profile.rules) ? profile.rules : []).map((rule) => ({
    ...rule,
    regex: new RegExp(rule.match, flags)
  }));

  const clients = new Set();
  let server = null;

  function emitLog(dir, text) {
    if (typeof log === 'function') {
      const raw = text === undefined || text === null ? '' : String(text);
      const truncated =
        raw.length > MAX_LOG_TEXT ? `${raw.slice(0, MAX_LOG_TEXT - 1)}…` : raw;
      log({ t: new Date().toISOString(), dir, text: truncated });
    }
  }

  function formatLines(lines) {
    if (!lines || lines.length === 0) return '';
    const formatted = lines.map((line) => `${replyPrefix}${line}${lineEnding}`);
    return blankLineBetween ? formatted.join(lineEnding) : formatted.join('');
  }

  function renderTemplate(str, match, extra) {
    return String(str).replace(/\$(\d)|\{([^}]+)\}/g, (_, grp, expr) => {
      if (grp !== undefined) {
        const n = Number(grp);
        return n >= 1 && n <= 9 && match && match[n] !== undefined ? match[n] : '';
      }
      if (extra && Object.prototype.hasOwnProperty.call(extra, expr)) {
        const v = extra[expr];
        return v !== undefined && v !== null ? String(v) : '';
      }
      const resolvedPath = expandGroups(expr, match);
      const val = getPath(state, resolvedPath);
      return val !== undefined && val !== null ? String(val) : '';
    });
  }

  function evalValue(rawVal, match, forceNumeric) {
    if (typeof rawVal !== 'string') {
      return clone(rawVal);
    }
    if (rawVal.endsWith(':int')) {
      const rendered = renderTemplate(rawVal.slice(0, -4), match);
      const parsed = Number.parseInt(rendered, 10);
      return Number.isNaN(parsed) ? 0 : parsed;
    }
    if (rawVal.endsWith(':num')) {
      const rendered = renderTemplate(rawVal.slice(0, -4), match);
      const parsed = Number(rendered);
      return Number.isNaN(parsed) ? 0 : parsed;
    }
    const rendered = renderTemplate(rawVal, match);
    if (forceNumeric) {
      const parsed = Number(rendered);
      return Number.isNaN(parsed) ? 0 : parsed;
    }
    return rendered;
  }

  function parseFiniteDelta(rawDelta, match) {
    if (typeof rawDelta === 'number') {
      return Number.isFinite(rawDelta) ? rawDelta : null;
    }
    if (typeof rawDelta !== 'string') {
      return null;
    }
    let parsed;
    if (rawDelta.endsWith(':int')) {
      const rendered = renderTemplate(rawDelta.slice(0, -4), match).trim();
      if (rendered === '') return null;
      parsed = Number.parseInt(rendered, 10);
    } else if (rawDelta.endsWith(':num')) {
      const rendered = renderTemplate(rawDelta.slice(0, -4), match).trim();
      if (rendered === '') return null;
      parsed = Number(rendered);
    } else {
      const rendered = renderTemplate(rawDelta, match).trim();
      if (rendered === '') return null;
      parsed = Number(rendered);
    }
    return Number.isFinite(parsed) ? parsed : null;
  }

  function writeToClient(client, text) {
    if (!text || client.socket.destroyed || !client.socket.writable) return false;
    client.socket.write(text);
    emitLog('out', text);
    return true;
  }

  function applyMatchedRule(rule, match) {
    if (rule.set && typeof rule.set === 'object') {
      for (const [rawKey, rawVal] of Object.entries(rule.set)) {
        const key = expandGroups(rawKey, match);
        const val = evalValue(rawVal, match, false);
        setPath(state, key, val);
      }
    }

    if (rule.add && typeof rule.add === 'object') {
      for (const [rawKey, rawDelta] of Object.entries(rule.add)) {
        const delta = parseFiniteDelta(rawDelta, match);
        if (delta === null) continue;
        const key = expandGroups(rawKey, match);
        const cur = getPath(state, key);
        const base = typeof cur === 'number' && Number.isFinite(cur) ? cur : 0;
        const next = base + delta;
        if (Number.isFinite(next)) {
          setPath(state, key, next);
        }
      }
    }

    if (rule.clamp && typeof rule.clamp === 'object') {
      for (const [rawKey, bounds] of Object.entries(rule.clamp)) {
        if (!Array.isArray(bounds) || bounds.length < 2) continue;
        const key = expandGroups(rawKey, match);
        const cur = getPath(state, key);
        if (typeof cur === 'number' && Number.isFinite(cur)) {
          const [min, max] = bounds;
          let next = cur;
          if (typeof min === 'number' && Number.isFinite(min)) {
            next = Math.max(min, next);
          }
          if (typeof max === 'number' && Number.isFinite(max)) {
            next = Math.min(max, next);
          }
          if (Number.isFinite(next)) {
            setPath(state, key, next);
          }
        }
      }
    }

    const replyLines = [];
    if (Array.isArray(rule.reply)) {
      for (const tpl of rule.reply) {
        replyLines.push(renderTemplate(tpl, match));
      }
    }

    if (rule.replyEach && typeof rule.replyEach === 'object' && rule.replyEach.of) {
      const targetPath = expandGroups(rule.replyEach.of, match);
      const target = getPath(state, targetPath);
      if (target && typeof target === 'object') {
        const lineTpl = rule.replyEach.line !== undefined ? rule.replyEach.line : '{key}: {value}';
        for (const [k, v] of Object.entries(target)) {
          replyLines.push(renderTemplate(lineTpl, match, { key: k, value: v }));
        }
      }
    }

    const broadcastLines = [];
    if (Array.isArray(rule.broadcast)) {
      for (const tpl of rule.broadcast) {
        broadcastLines.push(renderTemplate(tpl, match));
      }
    }

    return { replyLines, broadcastLines };
  }

  function handleLine(client, rawLine) {
    if (client.authState === 'WAIT_USER') {
      const user = rawLine.trim();
      emitLog('in', user);
      client.pendingUser = user;
      client.authState = 'WAIT_PASS';
      writeToClient(client, login.passwordPrompt || '');
      return;
    }

    if (client.authState === 'WAIT_PASS') {
      emitLog('in', rawLine);
      const expectedUser =
        login.user !== undefined && login.user !== null ? String(login.user) : '';
      const expectedPass =
        login.password !== undefined && login.password !== null ? String(login.password) : '';
      if (client.pendingUser === expectedUser && rawLine === expectedPass) {
        client.authState = 'READY';
        client.pendingUser = null;
        writeToClient(client, login.shellPrompt || '');
      } else {
        client.authState = 'WAIT_USER';
        client.pendingUser = null;
        writeToClient(client, `Login incorrect${lineEnding}${login.userPrompt || ''}`);
      }
      return;
    }

    const line = rawLine.trim();
    if (line === '') return;

    const now = Date.now();
    if (minGapMs > 0 && client.lastAcceptedAt !== null && now - client.lastAcceptedAt < minGapMs) {
      emitLog('dropped', line);
      return;
    }
    client.lastAcceptedAt = now;
    emitLog('in', line);

    if (echo) {
      writeToClient(client, `${rawLine}${lineEnding}`);
    }

    let matchedRule = null;
    let match = null;
    for (const rule of compiledRules) {
      const m = rule.regex.exec(line);
      if (m) {
        matchedRule = rule;
        match = m;
        break;
      }
    }

    let replyLines;
    let broadcastLines;
    if (matchedRule) {
      ({ replyLines, broadcastLines } = applyMatchedRule(matchedRule, match));
    } else {
      replyLines = unknownReply.map((tpl) => renderTemplate(tpl, null));
      broadcastLines = [];
    }

    let replyPayload = formatLines(replyLines);
    if (login && login.shellPrompt) {
      replyPayload += login.shellPrompt;
    }
    const broadcastPayload = formatLines(broadcastLines);

    const deliver = () => {
      if (replyPayload.length > 0) {
        writeToClient(client, replyPayload);
      }
      if (broadcastPayload.length > 0) {
        let sentCount = 0;
        for (const other of clients) {
          if (
            other !== client &&
            other.authState === 'READY' &&
            !other.socket.destroyed &&
            other.socket.writable
          ) {
            other.socket.write(broadcastPayload);
            sentCount++;
          }
        }
        if (sentCount > 0) {
          emitLog('out', broadcastPayload);
        }
      }
    };

    if (replyDelayMs > 0) {
      const timer = setTimeout(() => {
        client.timers.delete(timer);
        deliver();
      }, replyDelayMs);
      client.timers.add(timer);
    } else {
      deliver();
    }
  }

  function onConnection(socket) {
    socket.setEncoding('utf8');
    const addr = `${socket.remoteAddress || 'unknown'}:${socket.remotePort || 0}`;
    const client = {
      socket,
      addr,
      buffer: '',
      lastAcceptedAt: null,
      authState: login ? 'WAIT_USER' : 'READY',
      pendingUser: null,
      timers: new Set()
    };
    clients.add(client);
    emitLog('conn', addr);

    let greeting = formatLines(banner);
    if (login && login.userPrompt) {
      greeting += login.userPrompt;
    }
    if (greeting.length > 0) {
      writeToClient(client, greeting);
    }

    socket.on('data', (chunk) => {
      if (socket.destroyed) return;
      client.buffer += chunk;
      let nlIdx;
      while ((nlIdx = client.buffer.indexOf('\n')) !== -1) {
        let rawLine = client.buffer.slice(0, nlIdx);
        if (Buffer.byteLength(rawLine, 'utf8') > MAX_LINE_BYTES) {
          client.buffer = '';
          emitLog('dropped', 'line too long');
          socket.destroy();
          return;
        }
        client.buffer = client.buffer.slice(nlIdx + 1);
        if (rawLine.endsWith('\r')) {
          rawLine = rawLine.slice(0, -1);
        }
        handleLine(client, rawLine);
        if (socket.destroyed) return;
      }
      if (Buffer.byteLength(client.buffer, 'utf8') > MAX_LINE_BYTES) {
        client.buffer = '';
        emitLog('dropped', 'line too long');
        socket.destroy();
      }
    });

    socket.on('error', () => {
      // Errors are followed by close; prevent unhandled error crashes.
    });

    socket.on('close', () => {
      for (const timer of client.timers) {
        clearTimeout(timer);
      }
      client.timers.clear();
      if (clients.delete(client)) {
        emitLog('disc', addr);
      }
    });
  }

  return {
    get port() {
      if (server) {
        const addr = server.address();
        if (addr && typeof addr === 'object') return addr.port;
      }
      return bindPort;
    },

    address() {
      return server ? server.address() : null;
    },

    start() {
      if (server) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const srv = net.createServer(onConnection);
        const onStartupError = (err) => {
          srv.removeListener('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          srv.removeListener('error', onStartupError);
          srv.on('error', () => {});
          server = srv;
          resolve();
        };
        srv.once('error', onStartupError);
        srv.once('listening', onListening);
        srv.listen(bindPort, bindHost);
      });
    },

    stop() {
      if (!server) return Promise.resolve();
      const srv = server;
      server = null;
      for (const client of clients) {
        for (const timer of client.timers) {
          clearTimeout(timer);
        }
        client.timers.clear();
        client.socket.destroy();
      }
      clients.clear();
      return new Promise((resolve) => {
        srv.close(() => resolve());
      });
    },

    send(lines) {
      const list = Array.isArray(lines) ? lines : [];
      const payload = formatLines(list);
      let count = 0;
      for (const client of clients) {
        if (
          client.authState === 'READY' &&
          !client.socket.destroyed &&
          client.socket.writable
        ) {
          if (payload.length > 0) {
            client.socket.write(payload);
          }
          count++;
        }
      }
      if (payload.length > 0 && count > 0) {
        emitLog('out', payload);
      }
      return count;
    },

    reset() {
      state = clone(initialState);
    },

    getState() {
      return clone(state);
    },

    clientCount() {
      return clients.size;
    }
  };
}

module.exports = {
  validateProfile,
  loadProfiles,
  createSimulator
};
