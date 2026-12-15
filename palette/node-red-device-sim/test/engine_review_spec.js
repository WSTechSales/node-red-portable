'use strict';

const assert = require('assert');
const net = require('net');
const { createSimulator } = require('../lib/engine');

function connectClient(port) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.setEncoding('utf8');
    const state = { socket, buffer: '' };
    socket.on('data', (chunk) => {
      state.buffer += chunk;
    });
    socket.once('connect', () => resolve(state));
    socket.once('error', reject);
  });
}

function waitForText(client, substring, timeoutMs = 2000) {
  if (client.buffer.includes(substring)) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${JSON.stringify(substring)}; got ${JSON.stringify(client.buffer)}`));
    }, timeoutMs);
    const onData = () => {
      if (client.buffer.includes(substring)) {
        cleanup();
        resolve();
      }
    };
    const onClose = () => {
      cleanup();
      reject(new Error(`Socket closed while waiting for ${JSON.stringify(substring)}`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      client.socket.removeListener('data', onData);
      client.socket.removeListener('close', onClose);
    };
    client.socket.on('data', onData);
    client.socket.once('close', onClose);
  });
}

function waitForClose(socket, timeoutMs = 2000) {
  if (socket.destroyed) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.removeListener('close', onClose);
      reject(new Error('Timed out waiting for socket close'));
    }, timeoutMs);
    const onClose = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.once('close', onClose);
  });
}

describe('engine review fixes', function () {
  const cleanups = [];

  afterEach(async function () {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn();
    }
  });

  it('closes the socket and logs dropped when a 70 KiB line arrives without a newline', async function () {
    const logs = [];
    const sim = createSimulator({
      profile: { id: 'line-cap', port: 0, rules: [] },
      host: '127.0.0.1',
      port: 0,
      log: (entry) => logs.push(entry)
    });
    await sim.start();
    cleanups.push(() => sim.stop());

    const client = await connectClient(sim.port);
    cleanups.push(() => client.socket.destroy());

    const closed = waitForClose(client.socket);
    client.socket.write('a'.repeat(70 * 1024));
    await closed;

    assert.ok(
      logs.some((entry) => entry.dir === 'dropped' && entry.text === 'line too long'),
      'expected dropped log entry for line too long'
    );
  });

  it('truncates log entry text to 2000 chars with ellipsis when cut', async function () {
    const logs = [];
    const sim = createSimulator({
      profile: {
        id: 'log-cap',
        port: 0,
        rules: [{ match: '^ECHO (.+)$', reply: ['$1'] }]
      },
      host: '127.0.0.1',
      port: 0,
      log: (entry) => logs.push(entry)
    });
    await sim.start();
    cleanups.push(() => sim.stop());

    const client = await connectClient(sim.port);
    cleanups.push(() => client.socket.destroy());

    const payload = 'x'.repeat(2500);
    client.socket.write(`ECHO ${payload}\r\n`);
    await waitForText(client, `${payload}\r\n`);

    const inLog = logs.find((entry) => entry.dir === 'in');
    const outLog = logs.find((entry) => entry.dir === 'out');
    assert.ok(inLog, 'expected inbound log entry');
    assert.ok(outLog, 'expected outbound log entry');
    assert.strictEqual(inLog.text.length, 2000);
    assert.ok(inLog.text.endsWith('…'));
    assert.strictEqual(outLog.text.length, 2000);
    assert.ok(outLog.text.endsWith('…'));
  });

  it('does not deliver send() or broadcast to clients still at the login prompt', async function () {
    const sim = createSimulator({
      profile: {
        id: 'login-filter',
        port: 0,
        login: {
          user: 'admin',
          password: 'secret',
          userPrompt: 'user: ',
          passwordPrompt: 'pass: ',
          shellPrompt: '> '
        },
        rules: [{ match: '^PING$', reply: ['PONG'], broadcast: ['EVT'] }]
      },
      host: '127.0.0.1',
      port: 0
    });
    await sim.start();
    cleanups.push(() => sim.stop());

    const unauth = await connectClient(sim.port);
    cleanups.push(() => unauth.socket.destroy());
    await waitForText(unauth, 'user: ');

    const auth = await connectClient(sim.port);
    cleanups.push(() => auth.socket.destroy());
    await waitForText(auth, 'user: ');
    auth.socket.write('admin\r\n');
    await waitForText(auth, 'pass: ');
    auth.socket.write('secret\r\n');
    await waitForText(auth, '> ');

    const listener = await connectClient(sim.port);
    cleanups.push(() => listener.socket.destroy());
    await waitForText(listener, 'user: ');
    listener.socket.write('admin\r\n');
    await waitForText(listener, 'pass: ');
    listener.socket.write('secret\r\n');
    await waitForText(listener, '> ');

    unauth.buffer = '';
    auth.buffer = '';
    listener.buffer = '';

    const count = sim.send(['HELLO']);
    assert.strictEqual(count, 2);
    await waitForText(auth, 'HELLO\r\n');
    await waitForText(listener, 'HELLO\r\n');

    unauth.buffer = '';
    listener.buffer = '';
    auth.socket.write('PING\r\n');
    await waitForText(auth, 'PONG\r\n');
    await waitForText(listener, 'EVT\r\n');

    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.strictEqual(unauth.buffer, '');
  });

  it('leaves state unchanged when add receives a non-numeric delta and ignores non-finite clamp bounds', async function () {
    const sim = createSimulator({
      profile: {
        id: 'finite-math',
        port: 0,
        state: { count: 10, temp: 50 },
        rules: [
          { match: '^ADD (.+)$', add: { count: '$1' }, reply: ['OK'] },
          { match: '^BAD$', add: { count: NaN, missing: Infinity }, reply: ['OK'] },
          { match: '^CLAMP$', clamp: { temp: [NaN, 40] }, reply: ['OK'] }
        ]
      },
      host: '127.0.0.1',
      port: 0
    });
    await sim.start();
    cleanups.push(() => sim.stop());

    const client = await connectClient(sim.port);
    cleanups.push(() => client.socket.destroy());

    client.socket.write('ADD not-a-number\r\n');
    await waitForText(client, 'OK\r\n');
    assert.strictEqual(sim.getState().count, 10);

    client.buffer = '';
    client.socket.write('BAD\r\n');
    await waitForText(client, 'OK\r\n');
    assert.strictEqual(sim.getState().count, 10);
    assert.strictEqual(sim.getState().missing, undefined);

    client.buffer = '';
    client.socket.write('CLAMP\r\n');
    await waitForText(client, 'OK\r\n');
    assert.strictEqual(sim.getState().temp, 40);
  });
});
