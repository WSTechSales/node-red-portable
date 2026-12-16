'use strict';

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const path = require('path');

const { loadProfiles, createSimulator } = require('../lib/engine');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeMaskedText(text) {
  const payload = Buffer.from(String(text), 'utf8');
  const len = payload.length;
  const header =
    len < 126
      ? Buffer.from([0x81, 0x80 | len])
      : Buffer.from([0x81, 0x80 | 126, (len >> 8) & 0xff, len & 0xff]);
  const mask = crypto.randomBytes(4);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

function connectKodiWs(port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host,
      port,
      path: '/jsonrpc',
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
      assert.strictEqual(res.headers['sec-websocket-accept'], expectedAccept);

      let buf = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      const messages = [];
      const waiters = [];

      function notify() {
        for (let i = waiters.length - 1; i >= 0; i--) {
          waiters[i]();
        }
      }

      function parseFrames() {
        while (buf.length >= 2) {
          let offset = 2;
          let len = buf[1] & 0x7f;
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
          const payload = buf.subarray(offset, offset + len).toString('utf8');
          buf = buf.subarray(offset + len);
          messages.push(JSON.parse(payload));
        }
      }

      parseFrames();
      socket.on('data', (chunk) => {
        buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;
        parseFrames();
        notify();
      });
      socket.on('error', () => {});

      resolve({
        socket,
        messages,
        clear() {
          messages.length = 0;
        },
        sendRaw(raw) {
          socket.write(encodeMaskedText(raw));
        },
        sendRpc(obj) {
          socket.write(encodeMaskedText(JSON.stringify(obj)));
        },
        waitForCount(count, timeoutMs = 1500) {
          if (messages.length >= count) {
            return Promise.resolve(messages.slice(0, count));
          }
          return new Promise((resWait, rejWait) => {
            const timer = setTimeout(() => {
              const idx = waiters.indexOf(check);
              if (idx !== -1) waiters.splice(idx, 1);
              rejWait(new Error(`Timed out waiting for ${count} messages; got ${JSON.stringify(messages)}`));
            }, timeoutMs);
            function check() {
              if (messages.length >= count) {
                clearTimeout(timer);
                const idx = waiters.indexOf(check);
                if (idx !== -1) waiters.splice(idx, 1);
                resWait(messages.slice(0, count));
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

describe('kodi JSON-RPC profile', function () {
  const { profiles, warnings } = loadProfiles([path.join(__dirname, '..', 'profiles')]);
  const sims = [];
  const clients = [];

  async function startKodi(opts = {}) {
    assert.strictEqual(warnings.length, 0);
    const profile = profiles.get('kodi');
    assert.ok(profile, 'kodi profile must exist');
    const sim = createSimulator({ profile, host: '127.0.0.1', port: 0, ...opts });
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

  it('exposes expected kodi profile metadata', function () {
    const profile = profiles.get('kodi');
    assert.strictEqual(profile.id, 'kodi');
    assert.strictEqual(profile.model, 'Kodi (JSON-RPC over WebSocket)');
    assert.strictEqual(profile.port, 9090);
    assert.strictEqual(profile.transport, 'websocket');
    assert.strictEqual(profile.path, '/jsonrpc');
  });

  it('handles all Input.* methods and GUI.ShowNotification', async function () {
    const sim = await startKodi();
    const client = await connectKodiWs(sim.port);
    clients.push(client);

    const inputMethods = [
      'Input.Up',
      'Input.Down',
      'Input.Left',
      'Input.Right',
      'Input.Select',
      'Input.Back',
      'Input.ContextMenu',
      'Input.ShowOSD'
    ];

    for (let i = 0; i < inputMethods.length; i++) {
      const method = inputMethods[i];
      client.clear();
      client.sendRpc({ jsonrpc: '2.0', id: i + 1, method });
      const [reply] = await client.waitForCount(1);
      assert.deepStrictEqual(reply, { jsonrpc: '2.0', id: i + 1, result: 'OK' });
      assert.strictEqual(sim.getState().lastInput, method);
    }

    client.clear();
    const notifParams = { title: 'AV Room', message: 'Presentation Mode' };
    client.sendRpc({ jsonrpc: '2.0', id: 20, method: 'GUI.ShowNotification', params: notifParams });
    const [guiReply] = await client.waitForCount(1);
    assert.deepStrictEqual(guiReply, { jsonrpc: '2.0', id: 20, result: 'OK' });
    assert.deepStrictEqual(sim.getState().lastNotification, notifParams);
  });

  it('handles Player.Open, PlayPause, Stop, GetActivePlayers and pushes notifications', async function () {
    const sim = await startKodi();
    const client = await connectKodiWs(sim.port);
    const observer = await connectKodiWs(sim.port);
    clients.push(client, observer);

    client.sendRpc({ jsonrpc: '2.0', id: 'poll_players', method: 'Player.GetActivePlayers' });
    const [initialPlayers] = await client.waitForCount(1);
    assert.deepStrictEqual(initialPlayers, { jsonrpc: '2.0', id: 'poll_players', result: [] });
    client.clear();

    client.sendRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'Player.Open',
      params: { item: { file: '/media/demo.mp4' } }
    });
    const [openReply, onPlay] = await client.waitForCount(2);
    assert.deepStrictEqual(openReply, { jsonrpc: '2.0', id: 1, result: 'OK' });
    assert.deepStrictEqual(onPlay, {
      jsonrpc: '2.0',
      method: 'Player.OnPlay',
      params: {
        data: {
          item: { type: 'video', file: '/media/demo.mp4' },
          player: { playerid: 1, speed: 1 }
        },
        sender: 'xbmc'
      }
    });
    const [obsPlay] = await observer.waitForCount(1);
    assert.strictEqual(obsPlay.method, 'Player.OnPlay');
    assert.deepStrictEqual(sim.getState().player, {
      active: true,
      type: 'video',
      file: '/media/demo.mp4',
      speed: 1
    });
    client.clear();
    observer.clear();

    client.sendRpc({ jsonrpc: '2.0', id: 'poll_players', method: 'Player.GetActivePlayers' });
    const [activePlayers] = await client.waitForCount(1);
    assert.deepStrictEqual(activePlayers, {
      jsonrpc: '2.0',
      id: 'poll_players',
      result: [{ playerid: 1, type: 'video' }]
    });
    client.clear();

    client.sendRpc({ jsonrpc: '2.0', id: 2, method: 'Player.PlayPause', params: { playerid: 1 } });
    const [pauseReply, onPause] = await client.waitForCount(2);
    assert.deepStrictEqual(pauseReply, { jsonrpc: '2.0', id: 2, result: { speed: 0 } });
    assert.deepStrictEqual(onPause, {
      jsonrpc: '2.0',
      method: 'Player.OnPause',
      params: {
        data: { item: { type: 'video' }, player: { playerid: 1, speed: 0 } },
        sender: 'xbmc'
      }
    });
    assert.strictEqual(sim.getState().player.speed, 0);
    client.clear();

    client.sendRpc({ jsonrpc: '2.0', id: 3, method: 'Player.PlayPause', params: { playerid: 1 } });
    const [resumeReply, onResume] = await client.waitForCount(2);
    assert.deepStrictEqual(resumeReply, { jsonrpc: '2.0', id: 3, result: { speed: 1 } });
    assert.deepStrictEqual(onResume, {
      jsonrpc: '2.0',
      method: 'Player.OnResume',
      params: {
        data: { item: { type: 'video' }, player: { playerid: 1, speed: 1 } },
        sender: 'xbmc'
      }
    });
    assert.strictEqual(sim.getState().player.speed, 1);
    client.clear();

    client.sendRpc({ jsonrpc: '2.0', id: 4, method: 'Player.Stop', params: { playerid: 1 } });
    const [stopReply, onStop] = await client.waitForCount(2);
    assert.deepStrictEqual(stopReply, { jsonrpc: '2.0', id: 4, result: 'OK' });
    assert.deepStrictEqual(onStop, {
      jsonrpc: '2.0',
      method: 'Player.OnStop',
      params: {
        data: { end: false, item: { type: 'video' } },
        sender: 'xbmc'
      }
    });
    assert.strictEqual(sim.getState().player.active, false);
    assert.strictEqual(sim.getState().player.speed, 0);
    client.clear();

    client.sendRpc({ jsonrpc: '2.0', id: 'poll_players', method: 'Player.GetActivePlayers' });
    const [stoppedPlayers] = await client.waitForCount(1);
    assert.deepStrictEqual(stoppedPlayers, { jsonrpc: '2.0', id: 'poll_players', result: [] });
  });

  it('handles Application.GetProperties, SetVolume, SetMute and pushes OnVolumeChanged', async function () {
    const sim = await startKodi();
    const client = await connectKodiWs(sim.port);
    clients.push(client);

    client.sendRpc({
      jsonrpc: '2.0',
      id: 'poll_app',
      method: 'Application.GetProperties',
      params: { properties: ['volume', 'muted'] }
    });
    const [initProps] = await client.waitForCount(1);
    assert.deepStrictEqual(initProps, {
      jsonrpc: '2.0',
      id: 'poll_app',
      result: { volume: 50, muted: false }
    });
    client.clear();

    client.sendRpc({ jsonrpc: '2.0', id: 1, method: 'Application.SetVolume', params: { volume: 75 } });
    const [volReply, volNotif] = await client.waitForCount(2);
    assert.deepStrictEqual(volReply, { jsonrpc: '2.0', id: 1, result: 75 });
    assert.deepStrictEqual(volNotif, {
      jsonrpc: '2.0',
      method: 'Application.OnVolumeChanged',
      params: { data: { volume: 75, muted: false }, sender: 'xbmc' }
    });
    assert.strictEqual(sim.getState().volume, 75);
    client.clear();

    client.sendRpc({ jsonrpc: '2.0', id: 2, method: 'Application.SetVolume', params: { volume: 'decrement' } });
    const [decReply, decNotif] = await client.waitForCount(2);
    assert.deepStrictEqual(decReply, { jsonrpc: '2.0', id: 2, result: 70 });
    assert.strictEqual(decNotif.params.data.volume, 70);
    client.clear();

    client.sendRpc({ jsonrpc: '2.0', id: 3, method: 'Application.SetMute', params: { mute: true } });
    const [muteReply, muteNotif] = await client.waitForCount(2);
    assert.deepStrictEqual(muteReply, { jsonrpc: '2.0', id: 3, result: true });
    assert.deepStrictEqual(muteNotif, {
      jsonrpc: '2.0',
      method: 'Application.OnVolumeChanged',
      params: { data: { volume: 70, muted: true }, sender: 'xbmc' }
    });
    client.clear();

    client.sendRpc({ jsonrpc: '2.0', id: 4, method: 'Application.SetMute', params: { mute: 'toggle' } });
    const [unmuteReply, unmuteNotif] = await client.waitForCount(2);
    assert.deepStrictEqual(unmuteReply, { jsonrpc: '2.0', id: 4, result: false });
    assert.strictEqual(unmuteNotif.params.data.muted, false);
    client.clear();

    client.sendRpc({ jsonrpc: '2.0', id: 'poll_app', method: 'Application.GetProperties' });
    const [updatedProps] = await client.waitForCount(1);
    assert.deepStrictEqual(updatedProps, {
      jsonrpc: '2.0',
      id: 'poll_app',
      result: { volume: 70, muted: false }
    });
  });

  it('returns -32601 for unknown method with request id and -32700 for invalid JSON', async function () {
    const sim = await startKodi();
    const client = await connectKodiWs(sim.port);
    clients.push(client);

    client.sendRpc({ jsonrpc: '2.0', id: 'req-99', method: 'VideoLibrary.Scan' });
    const [notFound] = await client.waitForCount(1);
    assert.strictEqual(notFound.jsonrpc, '2.0');
    assert.strictEqual(notFound.id, 'req-99');
    assert.strictEqual(notFound.error.code, -32601);
    client.clear();

    client.sendRaw('{not valid json');
    const [parseErr] = await client.waitForCount(1);
    assert.strictEqual(parseErr.jsonrpc, '2.0');
    assert.strictEqual(parseErr.id, null);
    assert.strictEqual(parseErr.error.code, -32700);
  });
});
