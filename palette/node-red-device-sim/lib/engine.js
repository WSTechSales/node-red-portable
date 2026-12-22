'use strict';

const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const crypto = require('crypto');

const ID_RE = /^[a-z0-9-]+$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_LINE_BYTES = 64 * 1024;
const MAX_WS_FRAME_BYTES = 1024 * 1024;
const MAX_LOG_TEXT = 2000;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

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
  if (obj.transport !== undefined && obj.transport !== 'tcp' && obj.transport !== 'websocket') {
    return {
      ok: false,
      error: `${prefix}invalid transport "${obj.transport}" (must be "tcp" or "websocket")`
    };
  }
  if (obj.path !== undefined && (typeof obj.path !== 'string' || !obj.path.startsWith('/'))) {
    return {
      ok: false,
      error: `${prefix}invalid path "${obj.path}" (must be string starting with "/")`
    };
  }
  if (obj.rules !== undefined && !Array.isArray(obj.rules)) {
    return { ok: false, error: `${prefix}rules must be an array` };
  }
  if (obj.methods !== undefined) {
    if (!obj.methods || typeof obj.methods !== 'object' || Array.isArray(obj.methods)) {
      return { ok: false, error: `${prefix}methods must be an object` };
    }
    for (const [mName, spec] of Object.entries(obj.methods)) {
      const branches = Array.isArray(spec) ? spec : [spec];
      if (branches.length === 0) {
        return { ok: false, error: `${prefix}methods["${mName}"] must not be empty` };
      }
      for (const branch of branches) {
        if (!branch || typeof branch !== 'object' || Array.isArray(branch)) {
          return { ok: false, error: `${prefix}methods["${mName}"] entries must be objects` };
        }
      }
    }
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
    if (rule.replyEach && typeof rule.replyEach === 'object' && rule.replyEach.split !== undefined) {
      if (typeof rule.replyEach.split !== 'string') {
        return { ok: false, error: `${prefix}rule[${i}].replyEach.split must be a string` };
      }
      try {
        new RegExp(rule.replyEach.split);
      } catch (err) {
        return {
          ok: false,
          error: `${prefix}rule[${i}] invalid replyEach.split regex "${rule.replyEach.split}": ${err.message}`
        };
      }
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

function encodeWsFrame(opcode, data) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodeWsClose(code) {
  if (typeof code === 'number') {
    const buf = Buffer.allocUnsafe(2);
    buf.writeUInt16BE(code, 0);
    return encodeWsFrame(0x8, buf);
  }
  return encodeWsFrame(0x8, Buffer.alloc(0));
}

function createSimulator({ profile, host = '127.0.0.1', port, log }) {
  const bindHost = host || '127.0.0.1';
  const bindPort = port !== undefined ? port : profile.port;
  const transport = profile.transport === 'websocket' ? 'websocket' : 'tcp';
  const wsPath = typeof profile.path === 'string' && profile.path.startsWith('/') ? profile.path : '/';
  const lineEnding =
    profile.lineEnding !== undefined ? profile.lineEnding : (transport === 'websocket' ? '' : '\r\n');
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
  const jsonRpcMethods =
    profile.methods && typeof profile.methods === 'object' && !Array.isArray(profile.methods)
      ? profile.methods
      : null;
  const isJsonRpc = profile.protocol === 'jsonrpc' || jsonRpcMethods !== null;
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

  function lookupCtx(ctx, rawExpr) {
    const pipeIdx = rawExpr.indexOf('|');
    const pathExpr = pipeIdx === -1 ? rawExpr : rawExpr.slice(0, pipeIdx);
    const val = getPath(ctx, pathExpr);
    if (val !== undefined) return val;
    if (pipeIdx !== -1) {
      const fallback = rawExpr.slice(pipeIdx + 1);
      if (fallback === 'null') return null;
      if (fallback === 'true') return true;
      if (fallback === 'false') return false;
      if (fallback === '{}') return {};
      if (fallback === '[]') return [];
      const num = Number(fallback);
      if (fallback !== '' && Number.isFinite(num)) return num;
      return fallback;
    }
    return undefined;
  }

  function renderJsonValue(tpl, ctx) {
    if (tpl === null || typeof tpl !== 'object') {
      if (typeof tpl === 'string') {
        const single = /^\{([^}]+)\}$/.exec(tpl);
        if (single) {
          const resolved = lookupCtx(ctx, single[1]);
          return resolved === undefined ? null : clone(resolved);
        }
        return tpl.replace(/\{([^}]+)\}/g, (_, expr) => {
          const v = lookupCtx(ctx, expr);
          return v !== undefined && v !== null ? String(v) : '';
        });
      }
      return tpl;
    }
    if (Array.isArray(tpl)) {
      return tpl.map((item) => renderJsonValue(item, ctx));
    }
    const out = {};
    for (const [k, v] of Object.entries(tpl)) {
      if (!FORBIDDEN_KEYS.has(k)) {
        out[k] = renderJsonValue(v, ctx);
      }
    }
    return out;
  }

  function matchesWhen(when, ctx) {
    for (const [dotPath, cond] of Object.entries(when)) {
      const actual = getPath(ctx, dotPath);
      if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
        if (Object.prototype.hasOwnProperty.call(cond, '$type')) {
          const t = cond.$type;
          if (t === 'number') {
            if (typeof actual !== 'number' || !Number.isFinite(actual)) return false;
          } else if (t === 'array') {
            if (!Array.isArray(actual)) return false;
          } else if (typeof actual !== t) {
            return false;
          }
        }
        if (Object.prototype.hasOwnProperty.call(cond, '$exists')) {
          if (Boolean(actual !== undefined) !== Boolean(cond.$exists)) return false;
        }
      } else if (actual !== cond) {
        return false;
      }
    }
    return true;
  }

  function applyAddAndClamp(spec, match) {
    if (spec.add && typeof spec.add === 'object') {
      for (const [rawKey, rawDelta] of Object.entries(spec.add)) {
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

    if (spec.clamp && typeof spec.clamp === 'object') {
      for (const [rawKey, bounds] of Object.entries(spec.clamp)) {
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
  }

  function writeRawToClient(client, text) {
    if (!text || client.socket.destroyed || !client.socket.writable) return false;
    if (transport === 'websocket') {
      client.socket.write(encodeWsFrame(0x1, text));
    } else {
      client.socket.write(text);
    }
    return true;
  }

  function writeToClient(client, text) {
    if (!writeRawToClient(client, text)) return false;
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

    applyAddAndClamp(rule, match);

    const replyLines = [];
    if (Array.isArray(rule.reply)) {
      for (const tpl of rule.reply) {
        replyLines.push(renderTemplate(tpl, match));
      }
    }

    if (rule.replyEach && typeof rule.replyEach === 'object' && rule.replyEach.of) {
      const targetPath = expandGroups(rule.replyEach.of, match);
      const target = getPath(state, targetPath);
      const lineTpl = rule.replyEach.line !== undefined ? rule.replyEach.line : '{key}: {value}';
      if (typeof target === 'string' && typeof rule.replyEach.split === 'string') {
        const items = target.split(new RegExp(rule.replyEach.split)).filter(Boolean);
        for (let i = 0; i < items.length; i++) {
          replyLines.push(renderTemplate(lineTpl, match, { key: String(i), value: items[i] }));
        }
      } else if (target && typeof target === 'object') {
        for (const [k, v] of Object.entries(target)) {
          replyLines.push(renderTemplate(lineTpl, match, { key: k, value: v }));
        }
      }
    }

    if (Array.isArray(rule.replyAfter)) {
      for (const tpl of rule.replyAfter) {
        replyLines.push(renderTemplate(tpl, match));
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

  function scheduleClientDelivery(client, fn) {
    if (replyDelayMs > 0) {
      const timer = setTimeout(() => {
        client.timers.delete(timer);
        fn();
      }, replyDelayMs);
      client.timers.add(timer);
    } else {
      fn();
    }
  }

  function handleJsonRpc(client, rawText) {
    let req;
    try {
      req = JSON.parse(rawText);
    } catch (_err) {
      const errText = JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' }
      });
      scheduleClientDelivery(client, () => writeToClient(client, errText));
      return;
    }

    if (!req || typeof req !== 'object' || Array.isArray(req) || typeof req.method !== 'string' || req.method === '') {
      const reqId = req && typeof req === 'object' && !Array.isArray(req) && req.id !== undefined ? req.id : null;
      const errText = JSON.stringify({
        jsonrpc: '2.0',
        id: reqId,
        error: { code: -32600, message: 'Invalid Request' }
      });
      scheduleClientDelivery(client, () => writeToClient(client, errText));
      return;
    }

    const hasId = Object.prototype.hasOwnProperty.call(req, 'id') && req.id !== undefined;
    const reqId = hasId ? req.id : null;
    const methodsMap = jsonRpcMethods || {};
    const spec = Object.prototype.hasOwnProperty.call(methodsMap, req.method) ? methodsMap[req.method] : null;
    if (!spec) {
      if (hasId) {
        const errText = JSON.stringify({
          jsonrpc: '2.0',
          id: reqId,
          error: { code: -32601, message: 'Method not found' }
        });
        scheduleClientDelivery(client, () => writeToClient(client, errText));
      }
      return;
    }

    const params = req.params !== undefined ? req.params : {};
    const branches = Array.isArray(spec) ? spec : [spec];
    const ctx = { state, params, method: req.method };
    let chosen = null;
    for (const branch of branches) {
      if (!branch.when || matchesWhen(branch.when, ctx)) {
        chosen = branch;
        break;
      }
    }

    if (!chosen) {
      if (hasId) {
        const errText = JSON.stringify({
          jsonrpc: '2.0',
          id: reqId,
          error: { code: -32602, message: 'Invalid params' }
        });
        scheduleClientDelivery(client, () => writeToClient(client, errText));
      }
      return;
    }

    if (chosen.set && typeof chosen.set === 'object') {
      for (const [key, rawVal] of Object.entries(chosen.set)) {
        setPath(state, key, renderJsonValue(rawVal, ctx));
      }
    }

    applyAddAndClamp(chosen, null);

    const result = chosen.result !== undefined ? renderJsonValue(chosen.result, ctx) : 'OK';
    const replyText = hasId ? JSON.stringify({ jsonrpc: '2.0', id: reqId, result }) : null;

    const notifications = [];
    if (Array.isArray(chosen.notify)) {
      const defaultSender = profile.sender || 'xbmc';
      for (const item of chosen.notify) {
        if (!item || typeof item !== 'object') continue;
        const notifParams =
          item.params !== undefined
            ? renderJsonValue(item.params, ctx)
            : {
                data: item.data !== undefined ? renderJsonValue(item.data, ctx) : {},
                sender: item.sender !== undefined ? renderJsonValue(item.sender, ctx) : defaultSender
              };
        notifications.push(
          JSON.stringify({
            jsonrpc: '2.0',
            method: renderJsonValue(item.method, ctx),
            params: notifParams
          })
        );
      }
    }

    scheduleClientDelivery(client, () => {
      if (replyText) {
        writeToClient(client, replyText);
      }
      for (const notifText of notifications) {
        let sentCount = 0;
        for (const c of clients) {
          if (c.authState === 'READY' && writeRawToClient(c, notifText)) {
            sentCount++;
          }
        }
        if (sentCount > 0) {
          emitLog('out', notifText);
        }
      }
    });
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

    if (isJsonRpc) {
      handleJsonRpc(client, line);
      return;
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
    if (transport === 'websocket' && replyLines.length > 0 && lineEnding === '') {
      replyPayload = replyLines.map((l) => `${replyPrefix}${l}`).join('\n');
    }
    if (login && login.shellPrompt) {
      replyPayload += login.shellPrompt;
    }
    const broadcastPayload =
      transport === 'websocket' && broadcastLines.length > 0 && lineEnding === ''
        ? broadcastLines.map((l) => `${replyPrefix}${l}`).join('\n')
        : formatLines(broadcastLines);

    const deliver = () => {
      if (replyPayload.length > 0) {
        writeToClient(client, replyPayload);
      }
      if (broadcastPayload.length > 0) {
        let sentCount = 0;
        for (const other of clients) {
          if (other !== client && other.authState === 'READY' && writeRawToClient(other, broadcastPayload)) {
            sentCount++;
          }
        }
        if (sentCount > 0) {
          emitLog('out', broadcastPayload);
        }
      }
    };

    scheduleClientDelivery(client, deliver);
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

  function closeWsClient(client, code, immediate) {
    if (!client.closeSent && !client.socket.destroyed && client.socket.writable) {
      client.closeSent = true;
      client.socket.write(encodeWsClose(code));
    }
    if (immediate) {
      client.socket.destroy();
    } else {
      client.socket.end();
    }
  }

  function feedWsData(client, chunk) {
    if (!chunk || chunk.length === 0 || client.socket.destroyed) return;
    client.wsBuffer = client.wsBuffer.length > 0 ? Buffer.concat([client.wsBuffer, chunk]) : chunk;

    while (client.wsBuffer.length >= 2) {
      const b0 = client.wsBuffer[0];
      const b1 = client.wsBuffer[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      const len7 = b1 & 0x7f;

      if (rsv !== 0 || !masked) {
        emitLog('dropped', rsv !== 0 ? 'invalid rsv bits' : 'unmasked client frame');
        closeWsClient(client, 1002, true);
        return;
      }

      const isControl = (opcode & 0x08) !== 0;
      if (isControl && (!fin || len7 > 125)) {
        emitLog('dropped', 'invalid control frame');
        closeWsClient(client, 1002, true);
        return;
      }

      let offset = 2;
      let payloadLen = len7;
      if (len7 === 126) {
        if (client.wsBuffer.length < 4) return;
        payloadLen = client.wsBuffer.readUInt16BE(2);
        offset = 4;
      } else if (len7 === 127) {
        if (client.wsBuffer.length < 10) return;
        const bigLen = client.wsBuffer.readBigUInt64BE(2);
        // HOLD: Reject 64-bit WebSocket frames exceeding 1 MiB to cap memory per connection.
        if (bigLen > BigInt(MAX_WS_FRAME_BYTES)) {
          emitLog('dropped', 'frame too large');
          closeWsClient(client, 1009, true);
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_WS_FRAME_BYTES) {
        emitLog('dropped', 'frame too large');
        closeWsClient(client, 1009, true);
        return;
      }

      const totalLen = offset + 4 + payloadLen;
      if (client.wsBuffer.length < totalLen) return;

      const maskStart = offset;
      const payloadStart = offset + 4;
      const payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = client.wsBuffer[payloadStart + i] ^ client.wsBuffer[maskStart + (i & 3)];
      }
      client.wsBuffer = client.wsBuffer.subarray(totalLen);

      if (opcode === 0x8) {
        const closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        closeWsClient(client, closeCode, false);
        return;
      }
      if (opcode === 0x9) {
        if (!client.socket.destroyed && client.socket.writable) {
          client.socket.write(encodeWsFrame(0xA, payload));
        }
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (client.fragOpcode !== null) {
          closeWsClient(client, 1002, true);
          return;
        }
        if (opcode === 0x2) {
          closeWsClient(client, 1003, true);
          return;
        }
        if (fin) {
          handleLine(client, payload.toString('utf8'));
          if (client.socket.destroyed) return;
        } else {
          client.fragOpcode = opcode;
          client.fragChunks = [payload];
          client.fragBytes = payload.length;
        }
      } else if (opcode === 0x0) {
        if (client.fragOpcode === null) {
          closeWsClient(client, 1002, true);
          return;
        }
        client.fragBytes += payload.length;
        if (client.fragBytes > MAX_WS_FRAME_BYTES) {
          emitLog('dropped', 'frame too large');
          closeWsClient(client, 1009, true);
          return;
        }
        client.fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(client.fragChunks).toString('utf8');
          client.fragOpcode = null;
          client.fragChunks = [];
          client.fragBytes = 0;
          handleLine(client, full);
          if (client.socket.destroyed) return;
        }
      } else {
        closeWsClient(client, 1002, true);
        return;
      }
    }
  }

  function onHttpUpgrade(req, socket, head) {
    socket.on('error', () => {});

    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch (_err) {
      pathname = (req.url || '/').split('?')[0];
    }

    if (pathname !== wsPath) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }

    const upgradeHdr = String(req.headers.upgrade || '').toLowerCase();
    const wsKey = req.headers['sec-websocket-key'];
    const wsVer = req.headers['sec-websocket-version'];
    if (
      upgradeHdr !== 'websocket' ||
      typeof wsKey !== 'string' ||
      wsKey.trim() === '' ||
      (wsVer !== undefined && String(wsVer) !== '13')
    ) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }

    const accept = crypto
      .createHash('sha1')
      .update(wsKey.trim() + WS_GUID)
      .digest('base64');

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    const addr = `${socket.remoteAddress || 'unknown'}:${socket.remotePort || 0}`;
    const client = {
      socket,
      addr,
      buffer: '',
      wsBuffer: Buffer.alloc(0),
      fragOpcode: null,
      fragChunks: [],
      fragBytes: 0,
      closeSent: false,
      lastAcceptedAt: null,
      authState: 'READY',
      pendingUser: null,
      timers: new Set()
    };
    clients.add(client);
    emitLog('conn', addr);

    for (const line of banner) {
      writeToClient(client, `${replyPrefix}${line}${lineEnding}`);
    }

    socket.on('data', (chunk) => {
      feedWsData(client, chunk);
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

    if (head && head.length > 0) {
      feedWsData(client, head);
    }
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
        const srv =
          transport === 'websocket'
            ? http.createServer((_req, res) => {
                res.writeHead(404, { 'Content-Type': 'text/plain' });
                res.end('Not Found');
              })
            : net.createServer(onConnection);
        if (transport === 'websocket') {
          srv.on('upgrade', onHttpUpgrade);
        }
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
      if (typeof srv.closeAllConnections === 'function') {
        srv.closeAllConnections();
      }
      return new Promise((resolve) => {
        srv.close(() => resolve());
      });
    },

    send(lines) {
      const list = Array.isArray(lines) ? lines : [];
      if (transport === 'websocket') {
        let count = 0;
        for (const client of clients) {
          if (client.authState === 'READY' && !client.socket.destroyed && client.socket.writable) {
            count++;
          }
        }
        if (count === 0) return 0;
        for (const rawLine of list) {
          const text = `${replyPrefix}${rawLine}${lineEnding}`;
          if (text.length === 0) continue;
          const frame = encodeWsFrame(0x1, text);
          for (const client of clients) {
            if (client.authState === 'READY' && !client.socket.destroyed && client.socket.writable) {
              client.socket.write(frame);
            }
          }
          emitLog('out', text);
        }
        return count;
      }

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

    setState(key, value) {
      if (typeof key !== 'string' || key === '' || FORBIDDEN_KEYS.has(key)) {
        throw new Error('invalid state key');
      }
      state[key] = clone(value);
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
