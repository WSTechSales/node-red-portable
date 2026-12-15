'use strict';

const assert = require('assert').strict;
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { createManager } = require('../lib/manager');

function makeProfiles() {
  return new Map([
    ['nhd-ctl', {
      id: 'nhd-ctl',
      model: 'NHD-CTL-PROv2',
      api: 'NetworkHD_API_v6.7.pdf',
      port: 23,
      state: { video: { RX1: 'TX1' } },
    }],
    ['all', {
      id: 'all',
      model: 'Reserved-ID-Device',
      api: 'API 1.0',
      port: 5000,
      state: {},
    }],
  ]);
}

function createStubEngine(profileMap, opts = {}) {
  const instances = [];
  return {
    instances,
    loadProfiles(_dirs) {
      return { profiles: new Map(profileMap), warnings: [] };
    },
    createSimulator({ profile, host, port, log }) {
      const actualPort = port || profile.port;
      let state = JSON.parse(JSON.stringify(profile.state || {}));
      const clients = 0;
      let stopped = false;

      const sim = {
        profile,
        host,
        port: actualPort,
        get stopped() { return stopped; },
        async start() {
          if (opts.startDelayMs) {
            await new Promise((resolve) => setTimeout(resolve, opts.startDelayMs));
          }
          if (opts.failHosts && opts.failHosts.has(host)) {
            const err = new Error(`Failed to bind ${host}`);
            err.code = opts.failCode || 'EADDRINUSE';
            throw err;
          }
          log('conn', `listening ${host}:${actualPort}`);
        },
        async stop() {
          stopped = true;
        },
        send() {
          return clients;
        },
        reset() {
          state = JSON.parse(JSON.stringify(profile.state || {}));
        },
        getState() {
          return state;
        },
        clientCount() {
          return clients;
        },
      };

      instances.push(sim);
      return sim;
    },
  };
}

async function startServer(manager, middleware) {
  const app = express();
  if (middleware) {
    app.use(middleware);
  }
  manager.routes(app);

  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
      });
    });
  });
}

async function reqRaw(baseUrl, method, urlPath, { headers = {}, body } = {}) {
  const init = { method, headers };
  if (body !== undefined) {
    init.body = body;
  }
  const res = await fetch(`${baseUrl}${urlPath}`, init);
  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch (_err) {
      json = text;
    }
  }
  return { status: res.status, body: json };
}

describe('device-sim manager review fixes', function () {
  let tmpDir;
  let server;
  let baseUrl;
  let manager;

  beforeEach(function () {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'device-sim-review-'));
  });

  afterEach(async function () {
    if (manager) await manager.closeAll();
    if (server) await new Promise((resolve) => server.close(resolve));
    server = null;
    manager = null;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns 415 on text/plain POST /device-sim/sims with non-empty body', async function () {
    const stubEngine = createStubEngine(makeProfiles());
    manager = createManager({
      profileDirs: [path.join(tmpDir, 'profiles')],
      dataDir: tmpDir,
      log: { info: () => {}, warn: () => {} },
      engine: stubEngine,
    });
    ({ server, baseUrl } = await startServer(manager));

    const res = await reqRaw(baseUrl, 'POST', '/device-sim/sims', {
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ profile: 'nhd-ctl' }),
    });
    assert.equal(res.status, 415);
    assert.deepEqual(res.body, { error: 'Content-Type must be application/json' });

    const created = await reqRaw(baseUrl, 'POST', '/device-sim/sims', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile: 'nhd-ctl', name: 'ctl1' }),
    });
    assert.equal(created.status, 201);

    const resetRes = await reqRaw(baseUrl, 'POST', '/device-sim/sims/ctl1/reset');
    assert.equal(resetRes.status, 204);
  });

  it('returns 415 when upstream middleware pre-parsed a non-JSON body', async function () {
    const stubEngine = createStubEngine(makeProfiles());
    manager = createManager({
      profileDirs: [path.join(tmpDir, 'profiles')],
      dataDir: tmpDir,
      log: { info: () => {}, warn: () => {} },
      engine: stubEngine,
    });
    ({ server, baseUrl } = await startServer(manager, express.text({ type: 'text/plain' })));

    const res = await reqRaw(baseUrl, 'POST', '/device-sim/sims', {
      headers: { 'content-type': 'text/plain' },
      body: 'profile=nhd-ctl',
    });
    assert.equal(res.status, 415);
    assert.deepEqual(res.body, { error: 'Content-Type must be application/json' });
  });

  it('handles concurrent POSTs with the same name: one 201, one 409, only one sim listed', async function () {
    const stubEngine = createStubEngine(makeProfiles(), { startDelayMs: 30 });
    manager = createManager({
      profileDirs: [path.join(tmpDir, 'profiles')],
      dataDir: tmpDir,
      log: { info: () => {}, warn: () => {} },
      engine: stubEngine,
    });
    ({ server, baseUrl } = await startServer(manager));

    const payload = {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile: 'nhd-ctl', name: 'race-sim' }),
    };

    const [r1, r2] = await Promise.all([
      reqRaw(baseUrl, 'POST', '/device-sim/sims', payload),
      reqRaw(baseUrl, 'POST', '/device-sim/sims', payload),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const listed = await reqRaw(baseUrl, 'GET', '/device-sim/sims');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.length, 1);
    assert.equal(listed.body[0].name, 'race-sim');
  });

  it('keeps failing entries in running.json during restore()', async function () {
    const runningPath = path.join(tmpDir, 'running.json');
    const initialRecords = [
      { name: 'good-sim', profile: 'nhd-ctl', host: '127.0.0.11' },
      { name: 'bad-sim', profile: 'nhd-ctl', host: '127.0.0.12' },
    ];
    fs.writeFileSync(runningPath, JSON.stringify(initialRecords, null, 2));

    const warnings = [];
    const stubEngine = createStubEngine(makeProfiles(), {
      failHosts: new Set(['127.0.0.12']),
    });
    manager = createManager({
      profileDirs: [path.join(tmpDir, 'profiles')],
      dataDir: tmpDir,
      log: { info: () => {}, warn: (msg) => warnings.push(msg) },
      engine: stubEngine,
    });

    await manager.restore();

    assert.deepEqual(manager.list(), [
      { name: 'good-sim', profile: 'nhd-ctl', host: '127.0.0.11', port: 23, clients: 0 },
    ]);
    assert.ok(warnings.some((w) => w.includes('bad-sim')));

    const saved = JSON.parse(fs.readFileSync(runningPath, 'utf8'));
    assert.deepEqual(saved, initialRecords);
  });

  it('gives a profile with id "all" the default name "all-2"', async function () {
    const stubEngine = createStubEngine(makeProfiles());
    manager = createManager({
      profileDirs: [path.join(tmpDir, 'profiles')],
      dataDir: tmpDir,
      log: { info: () => {}, warn: () => {} },
      engine: stubEngine,
    });
    ({ server, baseUrl } = await startServer(manager));

    const first = await reqRaw(baseUrl, 'POST', '/device-sim/sims', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile: 'all' }),
    });
    assert.equal(first.status, 201);
    assert.equal(first.body.name, 'all-2');

    const second = await reqRaw(baseUrl, 'POST', '/device-sim/sims', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile: 'all' }),
    });
    assert.equal(second.status, 201);
    assert.equal(second.body.name, 'all-3');
  });
});
