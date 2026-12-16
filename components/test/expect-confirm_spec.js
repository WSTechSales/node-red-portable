"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const helper = require("node-red-node-test-helper");

helper.init(require.resolve("node-red"));

function requireCoreNode(relPath) {
  const resolved = require.resolve(`@node-red/nodes/${relPath}`, {
    paths: [path.resolve(__dirname, ".."), path.dirname(require.resolve("node-red"))],
  });
  return require(resolved);
}

const functionNode = requireCoreNode("core/function/10-function.js");
const statusNode = requireCoreNode("core/common/25-status.js");

const subflowDefs = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "expect-confirm.json"), "utf8")
);
const subflowTemplate = subflowDefs.find((n) => n.type === "subflow");

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeTestFlow(envOverrides = {}) {
  const env = Object.entries(envOverrides).map(([name, value]) => ({
    name,
    type: "num",
    value: String(value),
  }));
  return [
    { id: "tab1", type: "tab", label: "Test" },
    ...subflowDefs,
    { id: "in1", type: "helper", z: "tab1", wires: [["ec1"]] },
    {
      id: "ec1",
      type: `subflow:${subflowTemplate.id}`,
      z: "tab1",
      env,
      wires: [["outShow"], ["outTimeout"]],
    },
    { id: "outShow", type: "helper", z: "tab1" },
    { id: "outTimeout", type: "helper", z: "tab1" },
    { id: "stWatch", type: "status", z: "tab1", scope: ["ec1"], wires: [["outStatus"]] },
    { id: "outStatus", type: "helper", z: "tab1" },
  ];
}

function loadExpectConfirm(envOverrides = {}) {
  return new Promise((resolve) => {
    helper.load([functionNode, statusNode], makeTestFlow(envOverrides), () => {
      const shown = [];
      const timedOut = [];
      const events = [];
      const statuses = [];
      helper.getNode("outShow").on("input", (msg) => {
        shown.push(msg.payload);
        events.push({ port: "show", payload: msg.payload });
      });
      helper.getNode("outTimeout").on("input", (msg) => {
        timedOut.push(msg.payload);
        events.push({ port: "timeout", payload: msg.payload });
      });
      helper.getNode("outStatus").on("input", (msg) => {
        if (msg.status && msg.status.text !== undefined) {
          statuses.push(msg.status.text);
        }
      });
      resolve({
        inNode: helper.getNode("in1"),
        shown,
        timedOut,
        events,
        statuses,
      });
    });
  });
}

describe("expect-confirm component subflow", function () {
  before(function (done) {
    helper.startServer(done);
  });

  after(function (done) {
    helper.stopServer(done);
  });

  afterEach(async function () {
    await helper.unload();
  });

  it("passes state straight through when no expectation is pending", async function () {
    const { inNode, shown, timedOut, statuses } = await loadExpectConfirm({
      DEFAULT_TIMEOUT_MS: 80,
    });
    await waitMs(20);
    assert.strictEqual(statuses[statuses.length - 1], "0 pending");

    inNode.send({
      topic: "state",
      payload: { key: "apo.cameraMode", value: "NORMAL" },
    });
    await waitMs(20);

    assert.deepStrictEqual(shown, [
      { key: "apo.cameraMode", value: "NORMAL", pending: false },
    ]);
    assert.strictEqual(timedOut.length, 0);
  });

  it("confirms early on matching state and cancels timeout", async function () {
    const { inNode, shown, timedOut, statuses } = await loadExpectConfirm({
      DEFAULT_TIMEOUT_MS: 80,
    });
    await waitMs(15);

    inNode.send({
      topic: "expect",
      payload: { key: "room.mode", value: "presentation", timeoutMs: 70 },
    });
    await waitMs(15);
    assert.deepStrictEqual(shown, [
      { key: "room.mode", value: "presentation", pending: true },
    ]);
    assert.strictEqual(statuses[statuses.length - 1], "1 pending");

    inNode.send({
      topic: "state",
      payload: { key: "room.mode", value: "presentation" },
    });
    await waitMs(80);

    assert.deepStrictEqual(shown, [
      { key: "room.mode", value: "presentation", pending: true },
      { key: "room.mode", value: "presentation", pending: false },
    ]);
    assert.strictEqual(timedOut.length, 0);
    assert.strictEqual(statuses[statuses.length - 1], "0 pending");
  });

  it("holds mismatched state while pending, then emits output 2 and real value on timeout", async function () {
    const { inNode, shown, timedOut, events, statuses } = await loadExpectConfirm({
      DEFAULT_TIMEOUT_MS: 60,
    });
    await waitMs(15);

    inNode.send({
      topic: "state",
      payload: { key: "room.mode", value: "sleep" },
    });
    await waitMs(10);

    inNode.send({
      topic: "expect",
      payload: { key: "room.mode", value: "presentation", timeoutMs: 60 },
    });
    await waitMs(15);

    inNode.send({
      topic: "state",
      payload: { key: "room.mode", value: "collaboration" },
    });
    await waitMs(15);

    assert.strictEqual(shown.length, 2);
    assert.deepStrictEqual(shown[1], {
      key: "room.mode",
      value: "presentation",
      pending: true,
    });
    assert.strictEqual(timedOut.length, 0);

    await waitMs(60);

    assert.deepStrictEqual(timedOut, [
      { key: "room.mode", expected: "presentation", actual: "collaboration" },
    ]);
    assert.deepStrictEqual(shown[2], {
      key: "room.mode",
      value: "collaboration",
      pending: false,
    });
    assert.deepStrictEqual(events.slice(-2), [
      {
        port: "timeout",
        payload: { key: "room.mode", expected: "presentation", actual: "collaboration" },
      },
      {
        port: "show",
        payload: { key: "room.mode", value: "collaboration", pending: false },
      },
    ]);
    assert.strictEqual(statuses[statuses.length - 1], "0 pending");
  });

  it("replaces an older expectation and timer for the same key", async function () {
    const { inNode, shown, timedOut, statuses } = await loadExpectConfirm({
      DEFAULT_TIMEOUT_MS: 80,
    });
    await waitMs(15);

    inNode.send({
      topic: "state",
      payload: { key: "room.mode", value: "sleep" },
    });
    await waitMs(10);

    inNode.send({
      topic: "expect",
      payload: { key: "room.mode", value: "presentation", timeoutMs: 45 },
    });
    await waitMs(20);

    inNode.send({
      topic: "expect",
      payload: { key: "room.mode", value: "collaboration", timeoutMs: 70 },
    });
    await waitMs(35);

    // Original 45ms timer would have fired by now (20 + 35 = 55ms)
    assert.strictEqual(timedOut.length, 0);
    assert.strictEqual(statuses[statuses.length - 1], "1 pending");

    await waitMs(60);

    assert.deepStrictEqual(timedOut, [
      { key: "room.mode", expected: "collaboration", actual: "sleep" },
    ]);
    assert.deepStrictEqual(shown[shown.length - 1], {
      key: "room.mode",
      value: "sleep",
      pending: false,
    });
  });

  it("holds offline state while pending and falls back to offline on timeout", async function () {
    const { inNode, shown, timedOut, statuses } = await loadExpectConfirm({
      DEFAULT_TIMEOUT_MS: 50,
    });
    await waitMs(15);

    inNode.send({
      topic: "expect",
      payload: { key: "apo.cameraMode", value: "AUTO_FRAMING" },
    });
    await waitMs(15);

    inNode.send({
      topic: "state",
      payload: { key: "apo.cameraMode", value: "offline" },
    });
    await waitMs(10);

    // Pending wins over offline
    assert.deepStrictEqual(shown, [
      { key: "apo.cameraMode", value: "AUTO_FRAMING", pending: true },
    ]);
    assert.strictEqual(timedOut.length, 0);

    await waitMs(50);

    assert.deepStrictEqual(timedOut, [
      { key: "apo.cameraMode", expected: "AUTO_FRAMING", actual: "offline" },
    ]);
    assert.deepStrictEqual(shown[1], {
      key: "apo.cameraMode",
      value: "offline",
      pending: false,
    });
    assert.strictEqual(statuses[statuses.length - 1], "0 pending");
  });

  it("tracks independent keys and reports pending count in node status", async function () {
    const { inNode, statuses } = await loadExpectConfirm({
      DEFAULT_TIMEOUT_MS: 60,
    });
    await waitMs(15);

    inNode.send({
      topic: "expect",
      payload: { key: "k1", value: "v1", timeoutMs: 80 },
    });
    inNode.send({
      topic: "expect",
      payload: { key: "k2", value: "v2", timeoutMs: 80 },
    });
    await waitMs(20);
    assert.strictEqual(statuses[statuses.length - 1], "2 pending");

    inNode.send({ topic: "state", payload: { key: "k1", value: "v1" } });
    await waitMs(15);
    assert.strictEqual(statuses[statuses.length - 1], "1 pending");

    inNode.send({ topic: "state", payload: { key: "k2", value: "v2" } });
    await waitMs(15);
    assert.strictEqual(statuses[statuses.length - 1], "0 pending");
  });
});
