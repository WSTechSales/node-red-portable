'use strict';

const fs = require('fs');
const path = require('path');
const defaultEngine = require('./engine');

const MAX_LOG_ENTRIES = 200;
const MAX_BODY_BYTES = 1024 * 1024;
const SIM_NAME_RE = /^[A-Za-z0-9_-]{1,40}$/;

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function isLoopbackIPv4(host) {
  if (typeof host !== 'string') return false;
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return false;
    const n = Number(part);
    if (n < 0 || n > 255) return false;
  }
  return Number(parts[0]) === 127;
}

function hasJsonContentType(req) {
  const ct = req.headers && req.headers['content-type'];
  return typeof ct === 'string' && /^application\/json/i.test(ct.trim());
}

function abortWithStatus(req, res, status, message) {
  if (res.headersSent) return;
  req.pause();
  res.once('finish', () => {
    if (!req.destroyed) req.destroy();
  });
  res.status(status).json({ error: message });
}

function readJsonBody(req, res, next) {
  const ct = req.headers && req.headers['content-type'];
  const contentLength = req.headers && req.headers['content-length'];
  const hasZeroLength = contentLength === '0' && !(req.headers && req.headers['transfer-encoding']);

  if (req.body !== undefined) {
    if (typeof ct === 'string' && ct.trim() !== '' && !/^application\/json/i.test(ct.trim()) && !hasZeroLength) {
      return res.status(415).json({ error: 'Content-Type must be application/json' });
    }
    return next();
  }

  const isJsonCt = hasJsonContentType(req);
  if (!isJsonCt && contentLength !== undefined) {
    const len = Number(contentLength);
    if (Number.isFinite(len) && len > 0) {
      abortWithStatus(req, res, 415, 'Content-Type must be application/json');
      return;
    }
  }

  const chunks = [];
  let size = 0;
  let aborted = false;

  req.on('data', (chunk) => {
    if (aborted) return;
    if (!isJsonCt && chunk.length > 0) {
      aborted = true;
      abortWithStatus(req, res, 415, 'Content-Type must be application/json');
      return;
    }
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      aborted = true;
      abortWithStatus(req, res, 413, 'Request body too large');
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    if (aborted || res.headersSent) return;
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) {
      req.body = {};
      return next();
    }
    if (!isJsonCt) {
      return res.status(415).json({ error: 'Content-Type must be application/json' });
    }
    try {
      req.body = JSON.parse(raw);
      return next();
    } catch (_err) {
      return res.status(400).json({ error: 'Invalid JSON body' });
    }
  });

  req.on('error', (err) => {
    if (aborted || res.headersSent) return;
    aborted = true;
    res.status(400).json({ error: err.message });
  });
}

function createManager({ profileDirs = [], dataDir, log, engine } = {}) {
  const eng = engine || defaultEngine;
  const logger = {
    info: (log && typeof log.info === 'function') ? log.info : () => {},
    warn: (log && typeof log.warn === 'function') ? log.warn : () => {},
  };

  const runningFile = dataDir ? path.join(dataDir, 'running.json') : null;
  let profiles = new Map();
  const sims = new Map();
  const pending = new Map();

  function reloadProfiles() {
    const result = eng.loadProfiles(profileDirs);
    profiles = result.profiles || new Map();
    if (Array.isArray(result.warnings)) {
      for (const w of result.warnings) {
        logger.warn(w);
      }
    }
    return { profiles, warnings: result.warnings || [] };
  }

  function saveRunning(recordsOverride) {
    if (!runningFile) return;
    try {
      const records = recordsOverride || Array.from(sims.values()).map((entry) => ({
        name: entry.name,
        profile: entry.profileId,
        host: entry.host,
      }));
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(runningFile, JSON.stringify(records, null, 2));
    } catch (err) {
      logger.warn(`Failed to save ${runningFile}: ${err.message}`);
    }
  }

  function isNameTaken(name) {
    return sims.has(name) || pending.has(name);
  }

  function nextDefaultName(profileId) {
    if (profileId !== 'all' && !isNameTaken(profileId)) return profileId;
    for (let i = 2; ; i += 1) {
      const candidate = `${profileId}-${i}`;
      if (candidate !== 'all' && !isNameTaken(candidate)) return candidate;
    }
  }

  function findFreeHost() {
    const usedHosts = new Set([
      ...Array.from(sims.values(), (s) => s.host),
      ...Array.from(pending.values(), (p) => p.host),
    ]);
    for (let last = 11; last <= 254; last += 1) {
      const candidate = `127.0.0.${last}`;
      if (!usedHosts.has(candidate)) return candidate;
    }
    throw httpError(409, 'No free loopback addresses available in 127.0.0.11..127.0.0.254');
  }

  async function startSimInternal({ profile, name, host } = {}, { persist = true } = {}) {
    if (!profile || typeof profile !== 'string') {
      throw httpError(400, 'profile is required');
    }

    const prof = profiles.get(profile);
    if (!prof) {
      throw httpError(404, `Unknown profile: ${profile}`);
    }

    let simName;
    if (name !== undefined && name !== null) {
      if (typeof name !== 'string' || !SIM_NAME_RE.test(name) || name === 'all') {
        throw httpError(400, 'Invalid simulator name');
      }
      if (isNameTaken(name)) {
        throw httpError(409, `Simulator name already in use: ${name}`);
      }
      simName = name;
    } else {
      simName = nextDefaultName(prof.id);
    }

    let simHost;
    if (host !== undefined && host !== null && host !== '') {
      if (!isLoopbackIPv4(host)) {
        throw httpError(400, `Host must be in 127.0.0.0/8: ${host}`);
      }
      simHost = host;
    } else {
      simHost = findFreeHost();
    }

    for (const existing of [...sims.values(), ...pending.values()]) {
      if (existing.host === simHost && existing.port === prof.port) {
        throw httpError(409, `Address already in use: ${simHost}:${prof.port}`);
      }
    }

    pending.set(simName, {
      name: simName,
      host: simHost,
      port: prof.port,
    });

    try {
      const logBuf = [];
      const appendLog = (dirOrEntry, text) => {
        let entry;
        if (dirOrEntry && typeof dirOrEntry === 'object') {
          entry = {
            t: dirOrEntry.t || new Date().toISOString(),
            dir: String(dirOrEntry.dir || ''),
            text: dirOrEntry.text == null ? '' : String(dirOrEntry.text),
          };
        } else {
          entry = {
            t: new Date().toISOString(),
            dir: String(dirOrEntry || ''),
            text: text == null ? '' : String(text),
          };
        }
        logBuf.push(entry);
        if (logBuf.length > MAX_LOG_ENTRIES) {
          logBuf.splice(0, logBuf.length - MAX_LOG_ENTRIES);
        }
      };

      const sim = eng.createSimulator({
        profile: prof,
        host: simHost,
        port: prof.port,
        log: appendLog,
      });

      try {
        await sim.start();
      } catch (err) {
        if (err && err.code === 'EADDRINUSE') {
          throw httpError(409, `Address already in use: ${simHost}:${prof.port}`);
        }
        throw err;
      }

      sims.set(simName, {
        name: simName,
        profileId: prof.id,
        host: simHost,
        port: prof.port,
        sim,
        log: logBuf,
      });
    } finally {
      pending.delete(simName);
    }

    if (persist) {
      saveRunning();
    }

    logger.info(`Started ${simName} (${prof.id}) on ${simHost}:${prof.port}`);
    return {
      name: simName,
      profile: prof.id,
      host: simHost,
      port: prof.port,
    };
  }

  function startSim(opts) {
    return startSimInternal(opts, { persist: true });
  }

  async function stopSim(name) {
    if (name === 'all') {
      const entries = Array.from(sims.values());
      sims.clear();
      await Promise.allSettled(entries.map((entry) => entry.sim.stop()));
      saveRunning();
      logger.info(`Stopped all simulators (${entries.length})`);
      return;
    }

    const entry = sims.get(name);
    if (!entry) {
      throw httpError(404, `Unknown simulator: ${name}`);
    }

    sims.delete(name);
    await entry.sim.stop();
    saveRunning();
    logger.info(`Stopped ${name}`);
  }

  function list() {
    return Array.from(sims.values()).map((entry) => ({
      name: entry.name,
      profile: entry.profileId,
      host: entry.host,
      port: entry.port,
      clients: entry.sim.clientCount(),
    }));
  }

  function get(name) {
    const entry = sims.get(name);
    if (!entry) return null;
    return {
      name: entry.name,
      profile: entry.profileId,
      host: entry.host,
      port: entry.port,
      clients: entry.sim.clientCount(),
      state: entry.sim.getState(),
      log: entry.log.slice(),
    };
  }

  async function restore() {
    if (!runningFile || !fs.existsSync(runningFile)) return;

    let saved;
    try {
      saved = JSON.parse(fs.readFileSync(runningFile, 'utf8'));
    } catch (err) {
      logger.warn(`Failed to read ${runningFile}: ${err.message}`);
      return;
    }

    if (!Array.isArray(saved)) {
      logger.warn(`Invalid format in ${runningFile}: expected array`);
      return;
    }

    const failedRecords = [];
    for (const item of saved) {
      if (!item || typeof item !== 'object') {
        logger.warn(`Skipping invalid entry in ${runningFile}`);
        continue;
      }
      try {
        await startSimInternal(
          { profile: item.profile, name: item.name, host: item.host },
          { persist: false }
        );
      } catch (err) {
        logger.warn(`Failed to restore simulator ${item.name || item.profile}: ${err.message}`);
        failedRecords.push({
          name: item.name,
          profile: item.profile,
          host: item.host,
        });
      }
    }

    const restoredRecords = Array.from(sims.values()).map((entry) => ({
      name: entry.name,
      profile: entry.profileId,
      host: entry.host,
    }));
    saveRunning([...restoredRecords, ...failedRecords]);
  }

  async function closeAll() {
    const entries = Array.from(sims.values());
    sims.clear();
    await Promise.allSettled(entries.map((entry) => entry.sim.stop()));
  }

  function routes(app, needsPerm) {
    const perm = (permission) => (
      typeof needsPerm === 'function'
        ? needsPerm(permission)
        : (_req, _res, next) => next()
    );

    app.get('/device-sim/profiles', perm('device-sim.read'), (_req, res) => {
      const result = Array.from(profiles.values()).map((p) => ({
        id: p.id,
        model: p.model ?? '',
        port: p.port,
        api: p.api ?? '',
      }));
      res.json(result);
    });

    app.get('/device-sim/sims', perm('device-sim.read'), (_req, res) => {
      res.json(list());
    });

    app.post('/device-sim/sims', perm('device-sim.write'), readJsonBody, async (req, res) => {
      try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const created = await startSim({
          profile: body.profile,
          name: body.name,
          host: body.host,
        });
        res.status(201).json(created);
      } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
      }
    });

    app.delete('/device-sim/sims/:name', perm('device-sim.write'), async (req, res) => {
      try {
        await stopSim(req.params.name);
        res.status(204).end();
      } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
      }
    });

    app.get('/device-sim/sims/:name', perm('device-sim.read'), (req, res) => {
      const details = get(req.params.name);
      if (!details) {
        return res.status(404).json({ error: `Unknown simulator: ${req.params.name}` });
      }
      return res.json(details);
    });

    app.post('/device-sim/sims/:name/send', perm('device-sim.write'), readJsonBody, (req, res) => {
      const entry = sims.get(req.params.name);
      if (!entry) {
        return res.status(404).json({ error: `Unknown simulator: ${req.params.name}` });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      if (!Array.isArray(body.lines)) {
        return res.status(400).json({ error: 'lines must be an array' });
      }
      const sent = entry.sim.send(body.lines);
      return res.json({ sent });
    });

    app.post('/device-sim/sims/:name/state', perm('device-sim.write'), readJsonBody, (req, res) => {
      const entry = sims.get(req.params.name);
      if (!entry) {
        return res.status(404).json({ error: `Unknown simulator: ${req.params.name}` });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      if (typeof body.key !== 'string' || body.key === '' || !Object.prototype.hasOwnProperty.call(body, 'value')) {
        return res.status(400).json({ error: 'body must be {key: <non-empty string>, value: <JSON>}' });
      }
      try {
        entry.sim.setState(body.key, body.value);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      return res.status(204).end();
    });

    app.post('/device-sim/sims/:name/reset', perm('device-sim.write'), (req, res) => {
      const entry = sims.get(req.params.name);
      if (!entry) {
        return res.status(404).json({ error: `Unknown simulator: ${req.params.name}` });
      }
      entry.sim.reset();
      entry.log.length = 0;
      return res.status(204).end();
    });
  }

  reloadProfiles();

  return {
    routes,
    startSim,
    stopSim,
    list,
    get,
    restore,
    closeAll,
    reloadProfiles,
  };
}

module.exports = { createManager };
