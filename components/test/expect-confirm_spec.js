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

// HOLD: Node-RED function nodes execute in a Node.js vm realm, so their objects/arrays
// have vm-realm prototypes that fail assert.deepStrictEqual against main-realm literals.
function toMainRealm(value) {
  if (Array.isArray(value)) {
    return value.map(toMainRealm);
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = toMainRealm(v);
    }
    return out;
  }
  return value;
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
    { id: "in1", type: "helper", z: "tab1", x: 100, y: 100, wires: [["ec1"]] },
    {
      id: "ec1",
      type: `subflow:${subflowTemplate.id}`,
      z: "tab1",
      x: 260,
      y: 100,
      env,
      wires: [["outShow"], ["outTimeout"]],
    },
    { id: "outShow", type: "helper", z: "tab1", x: 440, y: 80, wires: [] },
    { id: "outTimeout", type: "helper", z: "tab1", x: 440, y: 130, wires: [] },
    { id: "stWatch", type: "status", z: "tab1", x: 260, y: 200, scope: ["ec1"], wires: [["outStatus"]] },
    { id: "outStatus", type: "helper", z: "tab1", x: 440, y: 200, wires: [] },
  ];
}

function loadExpectConfirm(envOverrides = {}) {
  return new Promise((resolve, reject) => {
    helper.load([functionNode, statusNode], makeTestFlow(envOverrides), (err) => {
      if (err) return reject(err);
      const shown = [];
      const timedOut = [];
      const events = [];
      const statuses = [];
      helper.getNode("outShow").on("input", (msg) => {
        const payload = toMainRealm(msg.payload);
        shown.push(payload);
        events.push({ port: "show", payload });
      });
      helper.getNode("outTimeout").on("input", (msg) => {
        const payload = toMainRealm(msg.payload);
        timedOut.push(payload);
        events.push({ port: "timeout", payload });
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
      DEFAULT_TIMEOUT_MS: 80,
    });
    await waitMs(15);

    inNode.send({
      topic: "state",
      payload: { key: "room.mode", value: "sleep" },
    });
    await waitMs(15);

    inNode.send({
      topic: "expect",
      payload: { key: "room.mode", value: "presentation", timeoutMs: 80 },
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

    await waitMs(80);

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
      DEFAULT_TIMEOUT_MS: 100,
    });
    await waitMs(15);

    inNode.send({
      topic: "state",
      payload: { key: "room.mode", value: "sleep" },
    });
    await waitMs(15);

    inNode.send({
      topic: "expect",
      payload: { key: "room.mode", value: "presentation", timeoutMs: 50 },
    });
    await waitMs(20);

    inNode.send({
      topic: "expect",
      payload: { key: "room.mode", value: "collaboration", timeoutMs: 100 },
    });
    await waitMs(50);

    // Original 50ms timer would have fired by now (20 + 50 = 70ms)
    assert.strictEqual(timedOut.length, 0);
    assert.strictEqual(statuses[statuses.length - 1], "1 pending");

    await waitMs(80);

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
      DEFAULT_TIMEOUT_MS: 70,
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
    await waitMs(15);

    // Pending wins over offline
    assert.deepStrictEqual(shown, [
      { key: "apo.cameraMode", value: "AUTO_FRAMING", pending: true },
    ]);
    assert.strictEqual(timedOut.length, 0);

    await waitMs(75);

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

  it("emits actual undefined on output 2 and value undefined pending false on output 1 when timing out with no prior state", async function () {
    const { inNode, shown, timedOut, events, statuses } = await loadExpectConfirm({
      DEFAULT_TIMEOUT_MS: 60,
    });
    await waitMs(15);

    inNode.send({
      topic: "expect",
      payload: { key: "room.power", value: "on", timeoutMs: 50 },
    });
    await waitMs(80);

    assert.deepStrictEqual(timedOut, [
      { key: "room.power", expected: "on", actual: undefined },
    ]);
    assert.deepStrictEqual(shown, [
      { key: "room.power", value: "on", pending: true },
      { key: "room.power", value: undefined, pending: false },
    ]);
    assert.deepStrictEqual(events.slice(-2), [
      {
        port: "timeout",
        payload: { key: "room.power", expected: "on", actual: undefined },
      },
      {
        port: "show",
        payload: { key: "room.power", value: undefined, pending: false },
      },
    ]);
    assert.strictEqual(statuses[statuses.length - 1], "0 pending");
  });

  it("confirms object-valued expectations regardless of key order and holds unequal objects", async function () {
    const { inNode, shown, timedOut, statuses } = await loadExpectConfirm({
      DEFAULT_TIMEOUT_MS: 80,
    });
    await waitMs(15);

    inNode.send({
      topic: "expect",
      payload: {
        key: "btn.state",
        value: { status: 1, text: "ON", tags: ["a", "b"] },
        timeoutMs: 90,
      },
    });
    await waitMs(15);

    inNode.send({
      topic: "state",
      payload: {
        key: "btn.state",
        value: { status: 2, text: "OFF", tags: ["a", "b"] },
      },
    });
    await waitMs(15);
    assert.strictEqual(shown.length, 1);

    inNode.send({
      topic: "state",
      payload: {
        key: "btn.state",
        value: { tags: ["a", "b"], text: "ON", status: 1 },
      },
    });
    await waitMs(95);

    assert.deepStrictEqual(shown, [
      {
        key: "btn.state",
        value: { status: 1, text: "ON", tags: ["a", "b"] },
        pending: true,
      },
      {
        key: "btn.state",
        value: { tags: ["a", "b"], text: "ON", status: 1 },
        pending: false,
      },
    ]);
    assert.strictEqual(timedOut.length, 0);
    assert.strictEqual(statuses[statuses.length - 1], "0 pending");
  });
});
