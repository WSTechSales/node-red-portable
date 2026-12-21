'use strict';

const net = require('net');

function parseAliasLines(text) {
  const inputs = {};
  const outputs = {};
  const usb = {};
  const unrecognized = [];
  const discovered = {};

  const lines = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  for (const raw of lines) {
    const line = raw.replace(/^[\s>]+/, '').trim();
    const m = line.match(/^(\S+)['’]s alias is\s+(\S.*?)$/i);
    if (!m) continue;
    const hostname = m[1];
    const alias = m[2];
    discovered[hostname] = alias;
    if (alias.toLowerCase() === 'null') {
      unrecognized.push({ hostname, alias });
      continue;
    }
    const combined = alias.match(/^in(\d+)out(\d+)(?:-\S*)?$/i);
    if (combined) {
      inputs[String(parseInt(combined[1], 10))] = alias;
      outputs[String(parseInt(combined[2], 10))] = alias;
      continue;
    }
    const am = alias.match(/^(in|out|usb)(\d+)(?:-\S*)?$/i);
    if (!am) {
      unrecognized.push({ hostname, alias });
      continue;
    }
    const kind = am[1].toLowerCase();
    const num = String(parseInt(am[2], 10));
    if (kind === 'in') inputs[num] = alias;
    else if (kind === 'out') outputs[num] = alias;
    else if (kind === 'usb') usb[num] = alias;
  }

  return {
    inputs,
    outputs,
    usb,
    counts: {
      inputs: Object.keys(inputs).length,
      outputs: Object.keys(outputs).length,
      usb: Object.keys(usb).length,
    },
    unrecognized,
    discovered,
  };
}

function probeNhdController(host, port = 23, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const cleanHost = String(host || '').trim();
    if (!cleanHost) {
      return reject(new Error('Controller IP / host is required'));
    }
    const cleanPort = Number(port) || 23;
    let buf = '';
    let settled = false;
    let idleTimer = null;
    const sock = new net.Socket();

    function done(err) {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(hardTimer);
      sock.destroy();
      if (err) return reject(err);
      resolve(parseAliasLines(buf));
    }

    const hardTimer = setTimeout(() => {
      if (buf.length > 0) done(null);
      else done(new Error(`Timed out connecting to ${cleanHost}:${cleanPort}`));
    }, timeoutMs);

    sock.on('error', (err) => done(new Error(`Connection failed (${cleanHost}:${cleanPort}): ${err.message}`)));
    sock.on('close', () => {
      if (!settled) done(null);
    });
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => done(null), 450);
    });

    sock.connect(cleanPort, cleanHost, () => {
      sock.write('config get name\r\n');
    });
  });
}

module.exports = {
  parseAliasLines,
  probeNhdController,
};
