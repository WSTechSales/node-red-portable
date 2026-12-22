'use strict';

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const {
  validateProfile,
  loadProfiles,
  createSimulator
} = require('../lib/engine');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      return false;
    }
    await delay(5);
  }
  return true;
}

function connectClient(port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    socket.setEncoding('utf8');
    const chunks = [];
    const waiters = [];

    function notify() {
      for (let i = waiters.length - 1; i >= 0; i--) {
        waiters[i]();
      }
    }

    socket.on('data', (chunk) => {
      chunks.push(chunk);
      notify();
    });

    socket.once('error', reject);
    socket.once('connect', () => {
      socket.removeListener('error', reject);
      socket.on('error', () => {});
      resolve({
        socket,
        chunks,
        get received() {
          return chunks.join('');
        },
        clear() {
          chunks.length = 0;
        },
        send(text) {
          socket.write(text);
        },
        waitFor(predicate, timeoutMs = 1000) {
          const current = chunks.join('');
          if (predicate(current, chunks)) {
            return Promise.resolve(current);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const idx = waiters.indexOf(check);
              if (idx !== -1) waiters.splice(idx, 1);
              rej(new Error(`Timed out waiting for data. Received: ${JSON.stringify(chunks.join(''))}`));
            }, timeoutMs);
            function check() {
              const buf = chunks.join('');
              if (predicate(buf, chunks)) {
                clearTimeout(timer);
                const idx = waiters.indexOf(check);
                if (idx !== -1) waiters.splice(idx, 1);
                res(buf);
              }
            }
            waiters.push(check);
          });
        },
        close() {
          socket.destroy();
        }
      });
    });
  });
}

function baseProfile(overrides = {}) {
  return {
    id: 'test-dev',
    model: 'TEST-1',
    port: 23,
    lineEnding: '\r\n',
    replyPrefix: '',
    banner: [],
    login: null,
    echo: false,
    minGapMs: 0,
    replyDelayMs: 0,
    blankLineBetween: false,
    caseInsensitive: true,
    state: {},
    rules: [],
    unknownReply: ['unknown command'],
    ...overrides
  };
}

describe('engine', function () {
  const activeSims = [];
  const openClients = [];

  async function startSim(profile, opts = {}) {
    const sim = createSimulator({
      profile,
      host: '127.0.0.1',
      port: 0,
      ...opts
    });
    activeSims.push(sim);
    await sim.start();
    return sim;
  }

  async function openClient(port) {
    const client = await connectClient(port);
    openClients.push(client);
    return client;
  }

  afterEach(async function () {
    while (openClients.length) {
      openClients.pop().close();
    }
    while (activeSims.length) {
      await activeSims.pop().stop();
    }
  });

  it('sends banner with replyPrefix and CRLF on connect', async function () {
    const sim = await startSim(
      baseProfile({
        banner: ['Welcome to NetworkHD', 'API v6.7'],
        replyPrefix: '>',
        lineEnding: '\r\n'
      })
    );
    const client = await openClient(sim.port);
    const data = await client.waitFor((s) => s.includes('API v6.7\r\n'));
    assert.strictEqual(data, '>Welcome to NetworkHD\r\n>API v6.7\r\n');
  });

  it('supports set/get round trip with $n keys and deep-copied getState()', async function () {
    const sim = await startSim(
      baseProfile({
        state: { video: { RX1: 'TX1' } },
        rules: [
          {
            match: '^matrix video set (\\S+) (\\S+)$',
            set: { 'video.$2': '$1' },
            reply: ['matrix video set $1 $2']
          },
          {
            match: '^matrix video get$',
            reply: ['matrix video get:'],
            replyEach: { of: 'video', line: '{value} {key}' }
          }
        ]
      })
    );
    const client = await openClient(sim.port);
    client.send('MATRIX VIDEO SET TX2 RX2\r\n');
    await client.waitFor((s) => s.includes('matrix video set TX2 RX2\r\n'));
    client.clear();

    client.send('matrix video get\r\n');
    const out = await client.waitFor((s) => s.includes('TX2 RX2\r\n'));
    assert.strictEqual(out, 'matrix video get:\r\nTX1 RX1\r\nTX2 RX2\r\n');

    const snapshot = sim.getState();
    assert.deepStrictEqual(snapshot, { video: { RX1: 'TX1', RX2: 'TX2' } });
    snapshot.video.RX1 = 'MUTATED';
    assert.strictEqual(sim.getState().video.RX1, 'TX1');

    sim.reset();
    assert.deepStrictEqual(sim.getState(), { video: { RX1: 'TX1' } });
  });

  it('setState replaces one top-level key, deep-copies the value, and rejects bad keys', async function () {
    const sim = await startSim(
      baseProfile({
        state: { video: { RX1: 'TX1' }, other: 1 },
        rules: [
          {
            match: '^matrix video get$',
            reply: ['matrix video get:'],
            replyEach: { of: 'video', line: '{value} {key}' }
          }
        ]
      })
    );
    const value = { 'OUT1-MAIN': 'NULL' };
    sim.setState('video', value);
    value['OUT1-MAIN'] = 'MUTATED';
    assert.deepStrictEqual(sim.getState(), { video: { 'OUT1-MAIN': 'NULL' }, other: 1 });
    const client = await openClient(sim.port);
    client.send('matrix video get\r\n');
    const out = await client.waitFor((s) => s.includes('NULL OUT1-MAIN\r\n'));
    assert.strictEqual(out, 'matrix video get:\r\nNULL OUT1-MAIN\r\n');
    assert.throws(() => sim.setState('__proto__', {}), /invalid state key/);
    assert.throws(() => sim.setState('', 1), /invalid state key/);
    sim.reset();
    assert.deepStrictEqual(sim.getState().video, { RX1: 'TX1' });
  });

  it('writes replyAfter lines after the replyEach lines', async function () {
    const sim = await startSim(
      baseProfile({
        state: { video: { RX1: 'TX1' } },
        rules: [
          {
            match: '^matrix video get$',
            reply: ['head:'],
            replyEach: { of: 'video', line: '{value} {key}' },
            replyAfter: ['', 'tail {video.RX1}']
          }
        ]
      })
    );
    const client = await openClient(sim.port);
    client.send('matrix video get\r\n');
    const out = await client.waitFor((s) => s.includes('tail TX1\r\n'));
    assert.strictEqual(out, 'head:\r\nTX1 RX1\r\n\r\ntail TX1\r\n');
  });

  it('preserves insertion order in replyEach', async function () {
    const sim = await startSim(
      baseProfile({
        state: {
          ports: { out1: 'in3', out2: 'in1', out3: 'in2' }
        },
        rules: [
          {
            match: '^list$',
            reply: ['ports:'],
            replyEach: { of: 'ports', line: '{key}={value}' }
          }
        ]
      })
    );
    const client = await openClient(sim.port);
    client.send('list\r\n');
    const out = await client.waitFor((s) => s.includes('out3=in2\r\n'));
    assert.strictEqual(out, 'ports:\r\nout1=in3\r\nout2=in1\r\nout3=in2\r\n');
  });

  it('performs add and clamp with :int conversion', async function () {
    const sim = await startSim(
      baseProfile({
        state: { volume: 98 },
        rules: [
          {
            match: '^SET AUDOUT_VOLUME (\\d+)$',
            set: { volume: '$1:int' },
            clamp: { volume: [0, 100] },
            reply: ['AUDOUT_VOLUME {volume}']
          },
          {
            match: '^VOLGAIN_INC$',
            add: { volume: 5 },
            clamp: { volume: [0, 100] },
            reply: ['VOLGAIN {volume}']
          },
          {
            match: '^VOLGAIN_DROP$',
            add: { volume: -200 },
            clamp: { volume: [0, 100] },
            reply: ['VOLGAIN {volume}']
          }
        ]
      })
    );
    const client = await openClient(sim.port);

    client.send('VOLGAIN_INC\r\n');
    await client.waitFor((s) => s === 'VOLGAIN 100\r\n');
    assert.strictEqual(sim.getState().volume, 100);
    client.clear();

    client.send('SET AUDOUT_VOLUME 42\r\n');
    await client.waitFor((s) => s === 'AUDOUT_VOLUME 42\r\n');
    assert.strictEqual(sim.getState().volume, 42);
    client.clear();

    client.send('VOLGAIN_DROP\r\n');
    await client.waitFor((s) => s === 'VOLGAIN 0\r\n');
    assert.strictEqual(sim.getState().volume, 0);
  });

  it('sends multi-line reply in a single socket write (one data event)', async function () {
    const sim = await startSim(
      baseProfile({
        rules: [
          {
            match: '^multi$',
            reply: ['line1', 'line2', 'line3', 'line4']
          }
        ]
      })
    );
    const client = await openClient(sim.port);
    let dataEvents = 0;
    client.socket.on('data', () => {
      dataEvents++;
    });

    client.send('multi\r\n');
    const out = await client.waitFor((s) => s.includes('line4\r\n'));
    await delay(30);
    assert.strictEqual(dataEvents, 1);
    assert.strictEqual(out, 'line1\r\nline2\r\nline3\r\nline4\r\n');
  });

  it('inserts an empty line (just lineEnding) when blankLineBetween is true', async function () {
    const sim = await startSim(
      baseProfile({
        replyPrefix: '>',
        lineEnding: '\r\n',
        blankLineBetween: true,
        rules: [
          {
            match: '^info$',
            reply: ['first', 'second', 'third']
          }
        ]
      })
    );
    const client = await openClient(sim.port);
    client.send('info\r\n');
    const out = await client.waitFor((s) => s.includes('>third\r\n'));
    assert.strictEqual(out, '>first\r\n\r\n>second\r\n\r\n>third\r\n');
  });

  it('sends broadcast only to other connected clients', async function () {
    const sim = await startSim(
      baseProfile({
        replyPrefix: '>',
        rules: [
          {
            match: '^route (\\S+) (\\S+)$',
            reply: ['routed $1->$2'],
            broadcast: ['notify $1->$2']
          }
        ]
      })
    );
    const clientA = await openClient(sim.port);
    const clientB = await openClient(sim.port);
    // Client 'connect' can fire before the server's 'connection' handler registers the socket.
    await waitUntil(() => sim.clientCount() === 2);
    assert.strictEqual(sim.clientCount(), 2);

    clientA.send('route TX1 RX1\r\n');
    const outA = await clientA.waitFor((s) => s.includes('routed TX1->RX1\r\n'));
    const outB = await clientB.waitFor((s) => s.includes('notify TX1->RX1\r\n'));
    await delay(30);

    assert.strictEqual(outA, '>routed TX1->RX1\r\n');
    assert.strictEqual(outB, '>notify TX1->RX1\r\n');
  });

  it('drops commands arriving faster than minGapMs and logs dropped', async function () {
    const logs = [];
    const sim = await startSim(
      baseProfile({
        minGapMs: 120,
        state: { count: 0 },
        rules: [
          {
            match: '^inc$',
            add: { count: 1 },
            reply: ['count={count}']
          }
        ]
      }),
      { log: (entry) => logs.push(entry) }
    );
    const client = await openClient(sim.port);

    client.send('inc\r\n');
    await client.waitFor((s) => s === 'count=1\r\n');
    client.clear();

    client.send('inc\r\n');
    await delay(40);
    assert.strictEqual(client.received, '');
    assert.strictEqual(sim.getState().count, 1);
    assert.ok(logs.some((e) => e.dir === 'dropped' && e.text === 'inc'));

    await delay(110);
    client.send('inc\r\n');
    await client.waitFor((s) => s === 'count=2\r\n');
    assert.strictEqual(sim.getState().count, 2);
  });

  it('enforces login failure and success flow including empty password and shellPrompt', async function () {
    const sim = await startSim(
      baseProfile({
        banner: ['Welcome'],
        login: {
          userPrompt: 'login: ',
          passwordPrompt: 'Password: ',
          user: 'admin',
          password: '',
          shellPrompt: '/ # '
        },
        rules: [{ match: '^ping$', reply: ['pong'] }]
      })
    );
    const client = await openClient(sim.port);

    const init = await client.waitFor((s) => s.endsWith('login: '));
    assert.strictEqual(init, 'Welcome\r\nlogin: ');
    client.clear();

    client.send('wrong\r\n');
    await client.waitFor((s) => s === 'Password: ');
    client.clear();
    client.send('badpass\r\n');
    const failed = await client.waitFor((s) => s.endsWith('login: '));
    assert.strictEqual(failed, 'Login incorrect\r\nlogin: ');
    client.clear();

    client.send('admin\r\n');
    await client.waitFor((s) => s === 'Password: ');
    client.clear();
    client.send('\r\n');
    const prompt = await client.waitFor((s) => s === '/ # ');
    assert.strictEqual(prompt, '/ # ');
    client.clear();

    client.send('ping\r\n');
    const resp = await client.waitFor((s) => s === 'pong\r\n/ # ');
    assert.strictEqual(resp, 'pong\r\n/ # ');
  });

  it('echoes received line before reply when echo is true', async function () {
    const sim = await startSim(
      baseProfile({
        echo: true,
        replyPrefix: '>',
        rules: [{ match: '^hello$', reply: ['world'] }]
      })
    );
    const client = await openClient(sim.port);
    client.send('hello\r\n');
    const out = await client.waitFor((s) => s.includes('>world\r\n'));
    assert.strictEqual(out, 'hello\r\n>world\r\n');
  });

  it('returns unknownReply on unmatched command and nothing when unknownReply is empty', async function () {
    const sim1 = await startSim(
      baseProfile({
        unknownReply: ['ERR_UNKNOWN']
      })
    );
    const c1 = await openClient(sim1.port);
    c1.send('nope\r\n');
    const out1 = await c1.waitFor((s) => s === 'ERR_UNKNOWN\r\n');
    assert.strictEqual(out1, 'ERR_UNKNOWN\r\n');

    const sim2 = await startSim(
      baseProfile({
        unknownReply: [],
        rules: [{ match: '^ok$', reply: ['YES'] }]
      })
    );
    const c2 = await openClient(sim2.port);
    c2.send('nope\r\nok\r\n');
    const out2 = await c2.waitFor((s) => s === 'YES\r\n');
    assert.strictEqual(out2, 'YES\r\n');
  });

  it('rejects invalid profiles (bad regex, bad id) and overrides in loadProfiles', function () {
    const badId = validateProfile(baseProfile({ id: 'Bad_ID!' }), 'bad-id.json');
    assert.strictEqual(badId.ok, false);
    assert.ok(badId.error.includes('bad-id.json'));

    const badRegex = validateProfile(
      baseProfile({ rules: [{ match: '[unclosed', reply: [] }] }),
      'bad-regex.json'
    );
    assert.strictEqual(badRegex.ok, false);
    assert.ok(badRegex.error.includes('bad-regex.json'));

    const badPort = validateProfile(baseProfile({ port: 70000 }), 'bad-port.json');
    assert.strictEqual(badPort.ok, false);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'device-sim-test-'));
    try {
      const dir1 = path.join(tmpRoot, 'd1');
      const dir2 = path.join(tmpRoot, 'd2');
      fs.mkdirSync(dir1);
      fs.mkdirSync(dir2);

      fs.writeFileSync(
        path.join(dir1, 'dev.json'),
        JSON.stringify(baseProfile({ id: 'dev-one', model: 'V1' }))
      );
      fs.writeFileSync(
        path.join(dir1, 'broken.json'),
        JSON.stringify(baseProfile({ id: 'INVALID_ID' }))
      );
      fs.writeFileSync(
        path.join(dir2, 'dev.json'),
        JSON.stringify(baseProfile({ id: 'dev-one', model: 'V2' }))
      );

      const { profiles, warnings } = loadProfiles([dir1, dir2, path.join(tmpRoot, 'missing')]);
      assert.strictEqual(profiles.size, 1);
      assert.strictEqual(profiles.get('dev-one').model, 'V2');
      assert.strictEqual(warnings.length, 1);
      assert.ok(warnings[0].includes('broken.json'));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  describe('shipped profile additions', function () {
    const { profiles } = loadProfiles([path.join(__dirname, '..', 'profiles')]);

    it('apo-vx20 handles SHOWOSD GUIDE, MIC_SRC, and REBOOT per API v1.1', async function () {
      const sim = await startSim(profiles.get('apo-vx20'));
      const before = sim.getState();
      assert.strictEqual(before.showOsd.GUIDE, 'OFF');
      assert.strictEqual(before.micSrc, 'AUTO');

      const c1 = await openClient(sim.port);
      c1.send('SET SHOWOSD GUIDE ON\r\n');
      assert.strictEqual(
        await c1.waitFor((s) => s.includes('SHOWOSD GUIDE ON\r\n')),
        '>SHOWOSD GUIDE ON\r\n'
      );

      const c2 = await openClient(sim.port);
      c2.send('GET SHOWOSD GUIDE\r\n');
      assert.strictEqual(
        await c2.waitFor((s) => s.includes('SHOWOSD GUIDE ON\r\n')),
        '>SHOWOSD GUIDE ON\r\n'
      );

      const c3 = await openClient(sim.port);
      c3.send('SET SHOWOSD GUIDE OFF\r\n');
      assert.strictEqual(
        await c3.waitFor((s) => s.includes('SHOWOSD GUIDE OFF\r\n')),
        '>SHOWOSD GUIDE OFF\r\n'
      );

      const c4 = await openClient(sim.port);
      c4.send('SET MIC_SRC EXTEND\r\n');
      assert.strictEqual(
        await c4.waitFor((s) => s.includes('MIC_SRC EXTEND\r\n')),
        '>MIC_SRC EXTEND\r\n'
      );

      const c5 = await openClient(sim.port);
      c5.send('GET MIC_SRC\r\n');
      assert.strictEqual(
        await c5.waitFor((s) => s.includes('MIC_SRC EXTEND\r\n')),
        '>MIC_SRC EXTEND\r\n'
      );

      const c6 = await openClient(sim.port);
      c6.send('SET MIC_SRC LOCAL\r\n');
      assert.strictEqual(
        await c6.waitFor((s) => s.includes('MIC_SRC LOCAL\r\n')),
        '>MIC_SRC LOCAL\r\n'
      );

      const stateBeforeReboot = sim.getState();
      const c7 = await openClient(sim.port);
      c7.send('REBOOT\r\n');
      assert.strictEqual(
        await c7.waitFor((s) => s.includes('REBOOT\r\n')),
        '>REBOOT\r\n'
      );
      assert.deepStrictEqual(sim.getState(), stateBeforeReboot);
    });

    it('nhd-ctl handles video_source_switch set and config get device info query per API v6.7', async function () {
      const sim = await startSim(profiles.get('nhd-ctl'));
      const client = await openClient(sim.port);
      await client.waitFor((s) => s.includes('Welcome to NetworkHD\r\n'));
      client.clear();

      client.send('config set device info video_source_switch=usb-c SOURCE2\r\n');
      const setReply = await client.waitFor((s) => s.includes('video_source_switch=usb-c SOURCE2\r\n'));
      assert.strictEqual(setReply, '>config set device info video_source_switch=usb-c SOURCE2\r\n');
      assert.strictEqual(sim.getState().videoSourceSwitch.SOURCE2, 'usb-c');
      assert.strictEqual(sim.getState().videoSourceSwitch.SOURCE1, 'hdmi');
      client.clear();

      client.send('config get device info SOURCE2\r\n');
      const getOneReply = await client.waitFor((s) => s.includes('}\r\n'));
      const oneJsonText = getOneReply
        .split('\r\n')
        .map((line) => line.replace(/^>/, ''))
        .slice(1)
        .join('\n');
      const oneJson = JSON.parse(oneJsonText);
      assert.deepStrictEqual(oneJson, {
        devices: [{ aliasname: 'SOURCE2', video_source_switch: 'usb-c' }]
      });
      client.clear();

      client.send('config get device info\r\n');
      const getAllReply = await client.waitFor((s) => s.includes('\t]\r\n>}\r\n'));
      const allJsonText = getAllReply
        .split('\r\n')
        .map((line) => line.replace(/^>/, ''))
        .slice(1)
        .join('\n');
      const allJson = JSON.parse(allJsonText);
      assert.strictEqual(allJson.devices.length, 4);
      assert.deepStrictEqual(allJson.devices[0], { aliasname: 'SOURCE1', video_source_switch: 'hdmi' });
      assert.deepStrictEqual(allJson.devices[1], { aliasname: 'SOURCE2', video_source_switch: 'usb-c' });
    });

    it('nhd-ctl answers filtered matrix video get and matrix usb get per API v6.7 sec 13.3', async function () {
      const sim = await startSim(profiles.get('nhd-ctl'));
      sim.setState('video', { 'OUT1-MAIN': 'IN2-COLLAB', 'OUT2-COLLAB': 'IN1-PRESENT', 'OUT3-UNUSED': 'NULL' });
      sim.setState('usb', { 'USB1-Camera': 'IN1-PRESENT', 'USB2-Spare': 'NULL' });
      const client = await openClient(sim.port);
      await client.waitFor((s) => s.includes('Welcome to NetworkHD\r\n'));
      client.clear();

      client.send('matrix video get OUT1-MAIN OUT2-COLLAB\r\n');
      const videoReply = await client.waitFor((s) => s.includes('OUT2-COLLAB\r\n') || s.includes('unknown command\r\n'));
      assert.strictEqual(
        videoReply,
        '>matrix video information:\r\n>IN2-COLLAB OUT1-MAIN\r\n>IN1-PRESENT OUT2-COLLAB\r\n'
      );
      assert.ok(!videoReply.includes('OUT3-UNUSED'));
      client.clear();

      client.send('matrix usb get USB1-Camera\r\n');
      const usbReply = await client.waitFor((s) => s.includes('USB1-Camera\r\n') || s.includes('unknown command\r\n'));
      assert.strictEqual(
        usbReply,
        '>matrix usb information:\r\n>IN1-PRESENT USB1-Camera\r\n'
      );
      assert.ok(!usbReply.includes('USB2-Spare'));
    });

    it('nhd-ctl answers config get devicejsonstring with Appendix A JSON and display groups', async function () {
      const sim = await startSim(profiles.get('nhd-ctl'));
      const client = await openClient(sim.port);
      await client.waitFor((s) => s.includes('Welcome to NetworkHD\r\n'));
      client.clear();

      client.send('config get devicejsonstring\r\n');
      const reply = await client.waitFor((s) => s.includes('>]\r\n') || s.includes('unknown command\r\n'));
      assert.ok(reply.startsWith('>device json string:[\r\n'), `unexpected header: ${reply.slice(0, 40)}`);
      const body = reply
        .split('\r\n')
        .map((line) => line.replace(/^>/, ''))
        .join('\n')
        .replace(/^device json string:/, '');
      const devices = JSON.parse(body);
      assert.strictEqual(devices.length, 7);
      const d1 = devices.find((d) => d.aliasName === 'DISPLAY1');
      const d2 = devices.find((d) => d.aliasName === 'DISPLAY2');
      assert.deepStrictEqual(d1.group, [{ name: 'Lobby', sequence: 2 }]);
      assert.deepStrictEqual(d2.group, [{ name: 'Lobby', sequence: 1 }]);
      const trx = devices.find((d) => d.aliasName === 'IN5OUT5-LAPTOP-LOUNGE');
      assert.deepStrictEqual(trx.group, [{ name: 'Lounge', sequence: 1 }]);
    });

    it('nhd-ctl handles IR, serial and CEC send/listen commands and broadcasts notify irinfo/cecinfo', async function () {
      const sim = await startSim(profiles.get('nhd-ctl'));
      const c1 = await openClient(sim.port);
      const c2 = await openClient(sim.port);
      await c1.waitFor((s) => s.includes('Welcome to NetworkHD\r\n'));
      await c2.waitFor((s) => s.includes('Welcome to NetworkHD\r\n'));
      c1.clear();
      c2.clear();

      c1.send('matrix infrared2 set DISPLAY1 api\r\n');
      assert.strictEqual(await c1.waitFor((s) => s.includes('\r\n')), '>matrix infrared2 set DISPLAY1 api\r\n');
      assert.strictEqual(sim.getState().infrared2.DISPLAY1, 'api');
      c1.clear();

      c1.send('matrix serial2 set DISPLAY1 api\r\n');
      assert.strictEqual(await c1.waitFor((s) => s.includes('\r\n')), '>matrix serial2 set DISPLAY1 api\r\n');
      assert.strictEqual(sim.getState().serial2.DISPLAY1, 'api');
      c1.clear();

      c1.send('config set device cec notify on DISPLAY1\r\n');
      assert.strictEqual(await c1.waitFor((s) => s.includes('\r\n')), '>config set device cec notify on DISPLAY1\r\n');
      assert.strictEqual(sim.getState().cecNotify.DISPLAY1, 'on');
      c1.clear();

      c1.send('cec "FF36" DISPLAY1\r\n');
      assert.strictEqual(await c1.waitFor((s) => s.includes('\r\n')), '>cec "FF36" DISPLAY1\r\n');
      assert.strictEqual(await c2.waitFor((s) => s.includes('notify cecinfo')), '>notify cecinfo DISPLAY1 "FF36"\r\n');
      c1.clear();
      c2.clear();

      c1.send('infrared "0000 0067 0000 0015" SOURCE1\r\n');
      assert.strictEqual(await c1.waitFor((s) => s.includes('\r\n')), '>infrared "0000 0067 0000 0015" SOURCE1\r\n');
      assert.strictEqual(await c2.waitFor((s) => s.includes('notify irinfo')), '>notify irinfo SOURCE1 "0000 0067 0000 0015"\r\n');
      c1.clear();
      c2.clear();

      c1.send('serial -b 115200-8n1 -r on -n on -h off "vol +80dB" SOURCE1\r\n');
      assert.strictEqual(
        await c1.waitFor((s) => s.includes('\r\n')),
        '>serial -b 115200-8n1 -r on -n on -h off "vol +80dB" SOURCE1\r\n'
      );
      c1.clear();

      c1.send('serial -b 19200-7e2 -r off -n off -h on "4c 6f 72 65 6d" DISPLAY1\r\n');
      assert.strictEqual(
        await c1.waitFor((s) => s.includes('\r\n')),
        '>serial -b 19200-7e2 -r off -n off -h on "4c 6f 72 65 6d" DISPLAY1\r\n'
      );
    });

    it('nhd-ctl handles reboot commands per API v6.7 sec 5.1 and reads state.devicelist', async function () {
      const sim = await startSim(profiles.get('nhd-ctl'));
      const c1 = await openClient(sim.port);
      await c1.waitFor((s) => s.includes('Welcome to NetworkHD\r\n'));
      c1.clear();

      c1.send('config set reboot\r\n');
      assert.strictEqual(await c1.waitFor((s) => s.includes('\r\n')), '>system will reboot now\r\n');
      assert.strictEqual(sim.getState().lastReboot, 'controller');
      c1.clear();

      c1.send('config set device reboot SOURCE1 DISPLAY1\r\n');
      const devReply = await c1.waitFor((s) => s.includes('>DISPLAY1\r\n'));
      assert.strictEqual(
        devReply,
        '>the following device will reboot now:\r\n>SOURCE1\r\n>DISPLAY1\r\n'
      );
      assert.strictEqual(sim.getState().lastReboot, 'SOURCE1 DISPLAY1');
      c1.clear();

      c1.send('config set device reboot S1 S2 S3 S4 S5 S6 S7\r\n');
      const manyReply = await c1.waitFor((s) => s.includes('>S7\r\n'));
      assert.strictEqual(
        manyReply,
        '>the following device will reboot now:\r\n>S1\r\n>S2\r\n>S3\r\n>S4\r\n>S5\r\n>S6\r\n>S7\r\n'
      );
      assert.strictEqual(sim.getState().lastReboot, 'S1 S2 S3 S4 S5 S6 S7');
      c1.clear();

      c1.send('config set device reboot\r\n');
      assert.strictEqual(await c1.waitFor((s) => s.includes('\r\n')), '>unknown command\r\n');
      c1.clear();

      sim.setState('devicelist', 'SOURCE1 DISPLAY2');
      c1.send('config get devicelist\r\n');
      assert.strictEqual(await c1.waitFor((s) => s.includes('\r\n')), '>devicelist is SOURCE1 DISPLAY2\r\n');
    });
  });
});
