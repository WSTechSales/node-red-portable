'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const { generateNhdDriver, mergeNhdTab, NHD_TAB_LABEL } = require('../lib/nhd-generator');
const { parseAliasLines, probeNhdController } = require('../lib/nhd-probe');

const BASE_DRIVER = path.resolve(__dirname, '../../../drivers/networkhd/nhd-ctl/nhd-ctl.json');
const baseFlow = JSON.parse(fs.readFileSync(BASE_DRIVER, 'utf8'));

test('generateNhdDriver sizes 2x5 (usb=0) cleanly with zero USB group and updated env vars', () => {
  const flow = generateNhdDriver({
    inputs: 2,
    outputs: 5,
    usb: 0,
    ip: '192.168.20.100',
    debugRaw: true,
    baseFlow,
  });
  const tab = flow.find((n) => n.type === 'tab');
  const env = Object.fromEntries((tab.env || []).map((e) => [e.name, e.value]));
  assert.equal(env.NHD_IP, '192.168.20.100');
  assert.equal(env.NHD_INPUTS, '2');
  assert.equal(env.NHD_OUTPUTS, '5');
  assert.equal(env.DEBUG_RAW, true);

  const groups = flow.filter((n) => n.type === 'group').map((n) => n.name);
  assert.ok(groups.includes('NHD Routing (2x5)'));
  assert.ok(groups.includes('NHD Audio Breakaway (2x5)'));
  assert.ok(!groups.some((g) => g.startsWith('NHD USB Routing')));
});

test('generateNhdDriver is idempotent when re-run on its own output', () => {
  const first = generateNhdDriver({ inputs: 2, outputs: 2, usb: 1, baseFlow });
  const second = generateNhdDriver({ inputs: 2, outputs: 2, usb: 1, baseFlow: first });
  assert.deepEqual(second, first);
});

test('mergeNhdTab preserves non-NHD tabs on upsert and deduplicates Watchdog subflow', () => {
  const generated = generateNhdDriver({ inputs: 2, outputs: 3, usb: 0, ip: '10.0.0.5', baseFlow });
  const current = [
    { id: 'avcomp_watchdog', type: 'subflow', name: 'Watchdog' },
    { id: 'avcomp_wd_fn', type: 'function', z: 'avcomp_watchdog' },
    { id: 'room_tab', type: 'tab', label: 'AV Room Control' },
    { id: 'room_n1', type: 'comment', z: 'room_tab', name: 'Keep me' },
    { id: 'old_nhd_tab', type: 'tab', label: NHD_TAB_LABEL },
    { id: 'old_nhd_n1', type: 'comment', z: 'old_nhd_tab', name: 'Replace me' },
  ];

  const { merged, preservedTabs, mode } = mergeNhdTab(current, generated, { replaceAll: false });
  assert.equal(mode, 'upsert');
  assert.deepEqual(preservedTabs, ['AV Room Control']);
  assert.equal(merged.filter((n) => n.type === 'subflow' && n.id === 'avcomp_watchdog').length, 1);
  assert.equal(merged.filter((n) => n.type === 'tab' && n.label === NHD_TAB_LABEL).length, 1);
  assert.ok(merged.some((n) => n.id === 'room_n1'));
  assert.ok(!merged.some((n) => n.id === 'old_nhd_n1'));

  const replaced = mergeNhdTab(current, generated, { replaceAll: true });
  assert.equal(replaced.mode, 'replace');
  assert.deepEqual(replaced.preservedTabs, []);
  assert.ok(!replaced.merged.some((n) => n.id === 'room_tab'));
});

test('parseAliasLines counts IN, OUT, USB and flags unrecognized aliases', () => {
  const raw = [
    "NHD-500-TX-01's alias is IN1-Media",
    "NHD-510-TX-02’s alias is IN2-BYOD",
    "NHD-500-RX-01's alias is OUT1-TL",
    "NHD-500-RX-05's alias is OUT5",
    "NHD-USB-TRX-01's alias is USB1-Camera",
    "NHD-500-RX-09's alias is null",
  ].join('\r\n');
  const parsed = parseAliasLines(raw);
  assert.deepEqual(parsed.counts, { inputs: 2, outputs: 2, usb: 1 });
  assert.equal(parsed.inputs['1'], 'IN1-Media');
  assert.equal(parsed.outputs['5'], 'OUT5');
  assert.equal(parsed.usb['1'], 'USB1-Camera');
  assert.equal(parsed.unrecognized.length, 1);
});

test('probeNhdController queries TCP server and parses config get name response', async () => {
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      if (chunk.toString('utf8').includes('config get name')) {
        socket.write("NHD-500-TX-01's alias is IN1-A\r\nNHD-500-RX-01's alias is OUT1-A\r\nNHD-500-RX-02's alias is OUT2-B\r\n");
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await probeNhdController('127.0.0.1', port, 2000);
    assert.deepEqual(res.counts, { inputs: 1, outputs: 2, usb: 0 });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
