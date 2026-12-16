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
      state: { video: { RX1: 'TX1' }, volume: 50 },
    }],
    ['apo-vx20', {
      id: 'apo-vx20',
      model: 'APO-VX20-UC v2',
      api: 'API 1.1',
      port: 23,
      state: { mute: false },
    }],
  ]);
}

function createStubEngine(profileMap, opts = {}) {
  const instances = [];
  return {
    instances,
    loadProfiles(_dirs) {
      return { profiles: new Map(profileMap), warnings: opts.warnings || [] };
    },
    createSimulator({ profile, host, port, log }) {
      const actualPort = port || profile.port;
      let state = JSON.parse(JSON.stringify(profile.state || {}));
      let clients = opts.initialClients ?? 0;
      let started = false;
      let stopped = false;
      const sentLines = [];

      const sim = {
        profile,
        host,
        port: actualPort,
        sentLines,
        get started() { return started; },
        get stopped() { return stopped; },
        setClients(n) { clients = n; },
        emitLog(dir, text) { log(dir, text); },
        async start() {
          if (opts.failKeys && opts.failKeys.has(`${host}:${actualPort}`)) {
            const err = new Error('Address already in use');
            err.code = 'EADDRINUSE';
            throw err;
          }
          started = true;
          log('conn', `listening ${host}:${actualPort}`);
        },
        async stop() {
          stopped = true;
        },
        send(lines) {
          sentLines.push(...lines);
          for (const line of lines) {
            log('out', line);
          }
          return clients;
        },
        reset() {
          state = JSON.parse(JSON.stringify(profile.state || {}));
        },
        getState() {
          return state;
        },
        setState(key, value) {
          if (key === '__proto__') throw new Error('invalid state key');
          state[key] = JSON.parse(JSON.stringify(value));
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

async function startServer(manager, { useExpressJson = false } = {}) {
  const app = express();
  if (useExpressJson) {
    app.use(express.json());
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

async function reqJson(baseUrl, method, urlPath, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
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

describe('device-sim manager', function () {
  let tmpDir;
  let server;
  let baseUrl;
  let stubEngine;
  let manager;

  beforeEach(async function () {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'device-sim-mgr-'));
    stubEngine = createStubEngine(makeProfiles());
    manager = createManager({
      profileDirs: [path.join(tmpDir, 'profiles')],
      dataDir: tmpDir,
      log: { info: () => {}, warn: () => {} },
      engine: stubEngine,
    });
    ({ server, baseUrl } = await startServer(manager));
  });

  afterEach(async function () {
    if (manager) await manager.closeAll();
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('lists available profiles', async function () {
    const res = await reqJson(baseUrl, 'GET', '/device-sim/profiles');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, [
      { id: 'nhd-ctl', model: 'NHD-CTL-PROv2', port: 23, api: 'NetworkHD_API_v6.7.pdf' },
      { id: 'apo-vx20', model: 'APO-VX20-UC v2', port: 23, api: 'API 1.1' },
    ]);
  });

  it('starts with default name/host and increments on second start', async function () {
    const first = await reqJson(baseUrl, 'POST', '/device-sim/sims', { profile: 'nhd-ctl' });
    assert.equal(first.status, 201);
    assert.deepEqual(first.body, {
      name: 'nhd-ctl',
      profile: 'nhd-ctl',
      host: '127.0.0.11',
      port: 23,
    });

    const second = await reqJson(baseUrl, 'POST', '/device-sim/sims', { profile: 'nhd-ctl' });
    assert.equal(second.status, 201);
    assert.deepEqual(second.body, {
      name: 'nhd-ctl-2',
      profile: 'nhd-ctl',
      host: '127.0.0.12',
      port: 23,
    });

    const listed = await reqJson(baseUrl, 'GET', '/device-sim/sims');
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body, [
      { name: 'nhd-ctl', profile: 'nhd-ctl', host: '127.0.0.11', port: 23, clients: 0 },
      { name: 'nhd-ctl-2', profile: 'nhd-ctl', host: '127.0.0.12', port: 23, clients: 0 },
    ]);
  });

  it('validates simulator names and rejects invalid or reserved names with 400', async function () {
    const invalidNames = ['all', 'bad/name', 'has space', 'foo.bar', '', 'a'.repeat(41)];
    for (const badName of invalidNames) {
      const res = await reqJson(baseUrl, 'POST', '/device-sim/sims', {
        profile: 'nhd-ctl',
        name: badName,
      });
      assert.equal(res.status, 400, `Expected 400 for name ${JSON.stringify(badName)}`);
      assert.equal(res.body.error, 'Invalid simulator name');
    }

    const validNames = ['a', 'Valid_Sim-01', 'a'.repeat(40)];
    for (const goodName of validNames) {
      const res = await reqJson(baseUrl, 'POST', '/device-sim/sims', {
        profile: 'nhd-ctl',
        name: goodName,
      });
      assert.equal(res.status, 201, `Expected 201 for name ${goodName}`);
      assert.equal(res.body.name, goodName);
    }
  });

  it('returns 409 on taken name or host:port collision', async function () {
    const created = await reqJson(baseUrl, 'POST', '/device-sim/sims', {
      profile: 'nhd-ctl',
      name: 'room1',
      host: '127.0.0.50',
    });
    assert.equal(created.status, 201);

    const dupName = await reqJson(baseUrl, 'POST', '/device-sim/sims', {
      profile: 'apo-vx20',
      name: 'room1',
    });
    assert.equal(dupName.status, 409);

    const dupAddr = await reqJson(baseUrl, 'POST', '/device-sim/sims', {
      profile: 'apo-vx20',
      name: 'room2',
      host: '127.0.0.50',
    });
    assert.equal(dupAddr.status, 409);
  });

  it('returns 400 on non-loopback or invalid host', async function () {
    for (const badHost of ['192.168.1.10', '10.0.0.1', '128.0.0.1', 'localhost', '127.0.0.999']) {
      const res = await reqJson(baseUrl, 'POST', '/device-sim/sims', {
        profile: 'nhd-ctl',
        host: badHost,
      });
      assert.equal(res.status, 400, `Expected 400 for ${badHost}`);
    }
  });

  it('returns 404 for unknown profile or unknown sim', async function () {
    const badProf = await reqJson(baseUrl, 'POST', '/device-sim/sims', { profile: 'does-not-exist' });
    assert.equal(badProf.status, 404);

    const getMissing = await reqJson(baseUrl, 'GET', '/device-sim/sims/missing');
    assert.equal(getMissing.status, 404);

    const delMissing = await reqJson(baseUrl, 'DELETE', '/device-sim/sims/missing');
    assert.equal(delMissing.status, 404);

    const sendMissing = await reqJson(baseUrl, 'POST', '/device-sim/sims/missing/send', { lines: ['hi'] });
    assert.equal(sendMissing.status, 404);

    const resetMissing = await reqJson(baseUrl, 'POST', '/device-sim/sims/missing/reset');
    assert.equal(resetMissing.status, 404);
  });

  it('stops a single sim and stops all sims', async function () {
    await reqJson(baseUrl, 'POST', '/device-sim/sims', { profile: 'nhd-ctl', name: 's1' });
    await reqJson(baseUrl, 'POST', '/device-sim/sims', { profile: 'nhd-ctl', name: 's2' });
    await reqJson(baseUrl, 'POST', '/device-sim/sims', { profile: 'apo-vx20', name: 's3' });

    const delOne = await reqJson(baseUrl, 'DELETE', '/device-sim/sims/s1');
    assert.equal(delOne.status, 204);
    assert.equal(stubEngine.instances[0].stopped, true);

    const delAll = await reqJson(baseUrl, 'DELETE', '/device-sim/sims/all');
    assert.equal(delAll.status, 204);
    assert.equal(stubEngine.instances[1].stopped, true);
    assert.equal(stubEngine.instances[2].stopped, true);

    const listed = await reqJson(baseUrl, 'GET', '/device-sim/sims');
    assert.deepEqual(listed.body, []);
  });

  it('supports send, reset, and GET sim with bounded 200-entry log', async function () {
    await reqJson(baseUrl, 'POST', '/device-sim/sims', { profile: 'nhd-ctl', name: 'ctl' });
    const sim = stubEngine.instances[0];
    sim.setClients(2);
    sim.getState().volume = 88;

    const sendRes = await reqJson(baseUrl, 'POST', '/device-sim/sims/ctl/send', {
      lines: ['notify video TX2 RX1', 'notify volume 88'],
    });
    assert.equal(sendRes.status, 200);
    assert.deepEqual(sendRes.body, { sent: 2 });
    assert.deepEqual(sim.sentLines, ['notify video TX2 RX1', 'notify volume 88']);

    for (let i = 0; i < 205; i += 1) {
      sim.emitLog('in', `cmd-${i}`);
    }

    const showRes = await reqJson(baseUrl, 'GET', '/device-sim/sims/ctl');
    assert.equal(showRes.status, 200);
    assert.equal(showRes.body.name, 'ctl');
    assert.equal(showRes.body.profile, 'nhd-ctl');
    assert.equal(showRes.body.host, '127.0.0.11');
    assert.equal(showRes.body.port, 23);
    assert.equal(showRes.body.clients, 2);
    assert.equal(showRes.body.state.volume, 88);
    assert.equal(showRes.body.log.length, 200);
    assert.equal(showRes.body.log[0].text, 'cmd-5');
    assert.equal(showRes.body.log[199].text, 'cmd-204');
    assert.ok(!Number.isNaN(Date.parse(showRes.body.log[0].t)));

    const resetRes = await reqJson(baseUrl, 'POST', '/device-sim/sims/ctl/reset');
    assert.equal(resetRes.status, 204);

    const afterReset = await reqJson(baseUrl, 'GET', '/device-sim/sims/ctl');
    assert.equal(afterReset.status, 200);
    assert.equal(afterReset.body.state.volume, 50);
    assert.deepEqual(afterReset.body.log, []);
  });

  it('replaces one top-level state key via POST /sims/:name/state', async function () {
    await reqJson(baseUrl, 'POST', '/device-sim/sims', { profile: 'nhd-ctl', name: 'ctl' });

    const ok = await reqJson(baseUrl, 'POST', '/device-sim/sims/ctl/state', {
      key: 'video',
      value: { 'OUT1-MAIN': 'NULL' },
    });
    assert.equal(ok.status, 204);
    const shown = await reqJson(baseUrl, 'GET', '/device-sim/sims/ctl');
    assert.deepEqual(shown.body.state.video, { 'OUT1-MAIN': 'NULL' });
    assert.equal(shown.body.state.volume, 50);

    const scalar = await reqJson(baseUrl, 'POST', '/device-sim/sims/ctl/state', { key: 'volume', value: 7 });
    assert.equal(scalar.status, 204);
    assert.equal((await reqJson(baseUrl, 'GET', '/device-sim/sims/ctl')).body.state.volume, 7);

    assert.equal((await reqJson(baseUrl, 'POST', '/device-sim/sims/ctl/state', { value: 1 })).status, 400);
    assert.equal((await reqJson(baseUrl, 'POST', '/device-sim/sims/ctl/state', { key: 'x' })).status, 400);
    assert.equal((await reqJson(baseUrl, 'POST', '/device-sim/sims/ctl/state', { key: '__proto__', value: {} })).status, 400);
    assert.equal((await reqJson(baseUrl, 'POST', '/device-sim/sims/missing/state', { key: 'a', value: 1 })).status, 404);
  });

  it('persists running.json on start/stop and restores on new manager', async function () {
    const runningPath = path.join(tmpDir, 'running.json');

    await reqJson(baseUrl, 'POST', '/device-sim/sims', {
      profile: 'nhd-ctl',
      name: 'main-ctl',
      host: '127.0.0.21',
    });
    await reqJson(baseUrl, 'POST', '/device-sim/sims', {
      profile: 'apo-vx20',
      name: 'bar-vx',
      host: '127.0.0.22',
    });

    let saved = JSON.parse(fs.readFileSync(runningPath, 'utf8'));
    assert.deepEqual(saved, [
      { name: 'main-ctl', profile: 'nhd-ctl', host: '127.0.0.21' },
      { name: 'bar-vx', profile: 'apo-vx20', host: '127.0.0.22' },
    ]);

    await reqJson(baseUrl, 'DELETE', '/device-sim/sims/bar-vx');
    saved = JSON.parse(fs.readFileSync(runningPath, 'utf8'));
    assert.deepEqual(saved, [
      { name: 'main-ctl', profile: 'nhd-ctl', host: '127.0.0.21' },
    ]);

    await manager.closeAll();
    saved = JSON.parse(fs.readFileSync(runningPath, 'utf8'));
    assert.equal(saved.length, 1);

    const stubEngine2 = createStubEngine(makeProfiles());
    const restoredManager = createManager({
      profileDirs: [path.join(tmpDir, 'profiles')],
      dataDir: tmpDir,
      log: { info: () => {}, warn: () => {} },
      engine: stubEngine2,
    });
    await restoredManager.restore();

    assert.deepEqual(restoredManager.list(), [
      { name: 'main-ctl', profile: 'nhd-ctl', host: '127.0.0.21', port: 23, clients: 0 },
    ]);
    assert.equal(stubEngine2.instances[0].started, true);
    await restoredManager.closeAll();
  });

  it('also works when express.json() middleware is mounted', async function () {
    const jsonServer = await startServer(manager, { useExpressJson: true });
    try {
      const res = await reqJson(jsonServer.baseUrl, 'POST', '/device-sim/sims', {
        profile: 'apo-vx20',
        name: 'with-middleware',
      });
      assert.equal(res.status, 201);
      assert.equal(res.body.name, 'with-middleware');
      assert.equal(res.body.host, '127.0.0.11');
    } finally {
      await new Promise((resolve) => jsonServer.server.close(resolve));
    }
  });
});
