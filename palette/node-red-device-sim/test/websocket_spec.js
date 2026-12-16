'use strict';

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');

const { validateProfile, createSimulator } = require('../lib/engine');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeMaskedFrame(opcode, data) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | len]);
  } else if (len < 65536) {
    header = Buffer.from([0x80 | opcode, 0x80 | 126, (len >> 8) & 0xff, len & 0xff]);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const mask = crypto.randomBytes(4);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

function connectWs(port, wsPath, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host,
      port,
      path: wsPath,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13'
      }
    });

    req.once('error', reject);
    req.once('response', (res) => {
      res.resume();
      reject(new Error(`Unexpected HTTP status ${res.statusCode}`));
    });

    req.once('upgrade', (res, socket, head) => {
      const expectedAccept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
      try {
        assert.strictEqual(res.headers['sec-websocket-accept'], expectedAccept);
      } catch (err) {
        socket.destroy();
        reject(err);
        return;
      }

      let buf = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      const frames = [];
      const waiters = [];
      let closed = false;

      function notify() {
        for (let i = waiters.length - 1; i >= 0; i--) {
          waiters[i]();
        }
      }

      function parseFrames() {
        while (buf.length >= 2) {
          const b0 = buf[0];
          const b1 = buf[1];
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          assert.strictEqual(masked, false, 'Server frames must be unmasked');
          let offset = 2;
          let len = b1 & 0x7f;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            offset = 10;
          }
          if (buf.length < offset + len) return;
          const payload = buf.subarray(offset, offset + len);
          buf = buf.subarray(offset + len);
          frames.push({ opcode, payload, text: payload.toString('utf8') });
        }
      }

      parseFrames();

      socket.on('data', (chunk) => {
        buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;
        parseFrames();
        notify();
      });
      socket.on('error', () => {});
      socket.on('close', () => {
        closed = true;
        notify();
      });

      resolve({
        socket,
        res,
        frames,
        sendText(text) {
          socket.write(encodeMaskedFrame(0x1, text));
        },
        sendPing(data) {
          socket.write(encodeMaskedFrame(0x9, data));
        },
        sendClose(code = 1000) {
          const b = Buffer.allocUnsafe(2);
          b.writeUInt16BE(code, 0);
          socket.write(encodeMaskedFrame(0x8, b));
        },
        waitForFrames(count, timeoutMs = 1500) {
          if (frames.length >= count) {
            return Promise.resolve(frames.slice(0, count));
          }
          return new Promise((resWait, rejWait) => {
            const timer = setTimeout(() => {
              const idx = waiters.indexOf(check);
              if (idx !== -1) waiters.splice(idx, 1);
              rejWait(new Error(`Timed out waiting for ${count} frames; got ${frames.length}`));
            }, timeoutMs);
            function check() {
              if (frames.length >= count) {
                clearTimeout(timer);
                const idx = waiters.indexOf(check);
                if (idx !== -1) waiters.splice(idx, 1);
                resWait(frames.slice(0, count));
              }
            }
            waiters.push(check);
          });
        },
        waitForClose(timeoutMs = 1500) {
          if (closed || socket.destroyed) return Promise.resolve();
          return new Promise((resClose, rejClose) => {
            const timer = setTimeout(() => {
              const idx = waiters.indexOf(check);
              if (idx !== -1) waiters.splice(idx, 1);
              rejClose(new Error('Timed out waiting for socket close'));
            }, timeoutMs);
            function check() {
              if (closed || socket.destroyed) {
                clearTimeout(timer);
                const idx = waiters.indexOf(check);
                if (idx !== -1) waiters.splice(idx, 1);
                resClose();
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

    req.end();
  });
}

describe('websocket transport', function () {
  const sims = [];
  const clients = [];

  async function startWsSim(profileOverrides = {}, opts = {}) {
    const sim = createSimulator({
      profile: {
        id: 'ws-dev',
        model: 'WS-1',
        port: 0,
        transport: 'websocket',
        path: '/ws',
        rules: [
          { match: '^ECHO (.+)$', reply: ['R:$1'] }
        ],
        ...profileOverrides
      },
      host: '127.0.0.1',
      port: 0,
      ...opts
    });
    sims.push(sim);
    await sim.start();
    return sim;
  }

  afterEach(async function () {
    while (clients.length) {
      clients.pop().close();
    }
    while (sims.length) {
      await sims.pop().stop();
    }
  });

  it('completes RFC 6455 handshake, masked text round-trip (short + 16-bit), and logs in/out', async function () {
    const logs = [];
    const sim = await startWsSim({}, { log: (entry) => logs.push(entry) });
    const client = await connectWs(sim.port, '/ws');
    clients.push(client);

    client.sendText('ECHO hello');
    const [f1] = await client.waitForFrames(1);
    assert.strictEqual(f1.opcode, 0x1);
    assert.strictEqual(f1.text, 'R:hello');

    const longPayload = 'a'.repeat(2000);
    client.sendText(`ECHO ${longPayload}`);
    const [, f2] = await client.waitForFrames(2);
    assert.strictEqual(f2.opcode, 0x1);
    assert.strictEqual(f2.text, `R:${longPayload}`);

    assert.ok(logs.some((e) => e.dir === 'conn'));
    assert.ok(logs.some((e) => e.dir === 'in' && e.text === 'ECHO hello'));
    assert.ok(logs.some((e) => e.dir === 'out' && e.text === 'R:hello'));
  });

  it('returns 404 on wrong upgrade path and plain HTTP requests', async function () {
    const sim = await startWsSim({ path: '/jsonrpc' });

    await assert.rejects(
      () => connectWs(sim.port, '/wrong'),
      /Unexpected HTTP status 404/
    );

    const status = await new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port: sim.port, path: '/wrong' }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
    });
    assert.strictEqual(status, 404);
  });

  it('answers ping with pong and handles close frame', async function () {
    const sim = await startWsSim();
    const client = await connectWs(sim.port, '/ws');
    clients.push(client);

    client.sendPing('keepalive');
    const [pong] = await client.waitForFrames(1);
    assert.strictEqual(pong.opcode, 0xA);
    assert.strictEqual(pong.text, 'keepalive');

    client.sendClose(1000);
    const [, closeFrame] = await client.waitForFrames(2);
    assert.strictEqual(closeFrame.opcode, 0x8);
    await client.waitForClose();
  });

  it('rejects 64-bit frames larger than 1 MiB', async function () {
    const logs = [];
    const sim = await startWsSim({}, { log: (entry) => logs.push(entry) });
    const client = await connectWs(sim.port, '/ws');
    clients.push(client);

    const oversizedHeader = Buffer.alloc(14);
    oversizedHeader[0] = 0x81;
    oversizedHeader[1] = 0x80 | 127;
    oversizedHeader.writeBigUInt64BE(BigInt(1024 * 1024 + 1), 2);
    client.socket.write(oversizedHeader);

    await client.waitForClose();
    assert.ok(logs.some((e) => e.dir === 'dropped' && e.text === 'frame too large'));
  });

  it('sends each sim.send() line as one text frame to all connected clients', async function () {
    const logs = [];
    const sim = await startWsSim({}, { log: (entry) => logs.push(entry) });
    const c1 = await connectWs(sim.port, '/ws');
    const c2 = await connectWs(sim.port, '/ws');
    clients.push(c1, c2);

    const count = sim.send(['EVENT_ONE', 'EVENT_TWO']);
    assert.strictEqual(count, 2);

    const frames1 = await c1.waitForFrames(2);
    const frames2 = await c2.waitForFrames(2);
    assert.deepStrictEqual(frames1.map((f) => f.text), ['EVENT_ONE', 'EVENT_TWO']);
    assert.deepStrictEqual(frames2.map((f) => f.text), ['EVENT_ONE', 'EVENT_TWO']);
    assert.ok(logs.some((e) => e.dir === 'out' && e.text === 'EVENT_ONE'));
    assert.ok(logs.some((e) => e.dir === 'out' && e.text === 'EVENT_TWO'));
  });

  it('validates websocket transport and path fields in validateProfile', function () {
    const badTransport = validateProfile({ id: 'ws1', port: 9090, transport: 'udp' }, 'ws.json');
    assert.strictEqual(badTransport.ok, false);

    const badPath = validateProfile({ id: 'ws1', port: 9090, transport: 'websocket', path: 'no-slash' }, 'ws.json');
    assert.strictEqual(badPath.ok, false);

    const valid = validateProfile({ id: 'ws1', port: 9090, transport: 'websocket', path: '/jsonrpc' }, 'ws.json');
    assert.strictEqual(valid.ok, true);
  });
});
