'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const { applyNhdEnv, mergeNhdTab, NHD_TAB_LABEL } = require('../lib/nhd-flow');
const { parseAliasLines, probeNhdController } = require('../lib/nhd-probe');

const BASE_DRIVER = path.resolve(__dirname, '../../../drivers/networkhd/nhd-ctl/nhd-ctl.json');
const baseFlow = JSON.parse(fs.readFileSync(BASE_DRIVER, 'utf8'));

const envOf = (flow) => Object.fromEntries(flow.find((n) => n.type === 'tab').env.map((e) => [e.name, e.value]));
const sans = (flow) => flow.map((n) => (n.type === 'tab' ? { ...n, env: undefined } : n));

test('applyNhdEnv sets the four NHD tab env vars', () => {
  const flow = applyNhdEnv(baseFlow, { inputs: 2, outputs: 5, ip: ' 192.0.2.7 ', debugRaw: true });
  assert.deepEqual(envOf(flow), {
    ...envOf(baseFlow),
    NHD_IP: '192.0.2.7', NHD_INPUTS: '2', NHD_OUTPUTS: '5', DEBUG_RAW: 'true',
  });
});

test('applyNhdEnv keeps the stored IP and DEBUG_RAW when not given', () => {
  const before = envOf(baseFlow);
  const env = envOf(applyNhdEnv(baseFlow, { inputs: 3, outputs: 4 }));
  assert.equal(env.NHD_IP, before.NHD_IP);
  assert.equal(env.DEBUG_RAW, before.DEBUG_RAW);
});

test('applyNhdEnv output is the stored driver plus env values, nothing else', () => {
  const flow = applyNhdEnv(baseFlow, { inputs: 8, outputs: 8, ip: '192.0.2.7', debugRaw: false });
  assert.deepEqual(sans(flow), sans(baseFlow));
  assert.notEqual(flow, baseFlow);
  assert.deepEqual(envOf(baseFlow), envOf(JSON.parse(fs.readFileSync(BASE_DRIVER, 'utf8'))));
});

test('applyNhdEnv rejects out-of-range counts', () => {
  assert.throws(() => applyNhdEnv(baseFlow, { inputs: 0, outputs: 2 }), /inputs/);
  assert.throws(() => applyNhdEnv(baseFlow, { inputs: 2, outputs: 65 }), /outputs/);
});

test('mergeNhdTab preserves non-NHD tabs on upsert and deduplicates Watchdog subflow', () => {
  const generated = applyNhdEnv(baseFlow, { inputs: 2, outputs: 3, ip: '10.0.0.5' });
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
  assert.equal(envOf(merged.filter((n) => n.id !== 'room_tab' && n.id !== 'old_nhd_tab')).NHD_IP, '10.0.0.5');
});

test('mergeNhdTab with replaceAll drops every other tab', () => {
  const generated = applyNhdEnv(baseFlow, { inputs: 2, outputs: 3 });
  const current = [{ id: 'room_tab', type: 'tab', label: 'AV Room Control' }];
  const replaced = mergeNhdTab(current, generated, { replaceAll: true });
  assert.equal(replaced.mode, 'replace');
  assert.deepEqual(replaced.preservedTabs, []);
  assert.ok(!replaced.merged.some((n) => n.id === 'room_tab'));
  assert.deepEqual(replaced.merged, generated);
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

test('parseAliasLines registers a combined TRX alias as both an input and an output', () => {
  const raw = [
    "NHD-500-TX-01's alias is IN1-Media",
    "NHD-500-TRX-02's alias is IN2OUT1-Laptop-Lounge",
    "NHD-500-TRX-03's alias is in3out2",
    "NHD-500-TRX-04's alias is IN4OUTx",
    "NHD-500-TRX-05's alias is IN5OUT-Lounge",
  ].join('\n');
  const parsed = parseAliasLines(raw);
  assert.deepEqual(parsed.counts, { inputs: 3, outputs: 2, usb: 0 });
  assert.equal(parsed.inputs['2'], 'IN2OUT1-Laptop-Lounge');
  assert.equal(parsed.outputs['1'], 'IN2OUT1-Laptop-Lounge');
  assert.equal(parsed.inputs['3'], 'in3out2');
  assert.equal(parsed.outputs['2'], 'in3out2');
  assert.deepEqual(parsed.unrecognized.map((u) => u.alias), ['IN4OUTx', 'IN5OUT-Lounge']);
});

test('parseAliasLines flags aliases containing spaces as unrecognized', () => {
  const raw = [
    "NHD-500-TX-01's alias is IN1-Media",
    "NHD-500-TX-02's alias is IN2-West Hall",
    "NHD-500-TRX-03's alias is IN3OUT3-East Wing",
    "NHD-500-RX-01's alias is OUT1-Main",
  ].join('\n');
  const parsed = parseAliasLines(raw);
  assert.deepEqual(parsed.counts, { inputs: 1, outputs: 1, usb: 0 });
  assert.deepEqual(parsed.inputs, { '1': 'IN1-Media' });
  assert.deepEqual(parsed.outputs, { '1': 'OUT1-Main' });
  assert.deepEqual(parsed.unrecognized, [
    { hostname: 'NHD-500-TX-02', alias: 'IN2-West Hall' },
    { hostname: 'NHD-500-TRX-03', alias: 'IN3OUT3-East Wing' },
  ]);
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
