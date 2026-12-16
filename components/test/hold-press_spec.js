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
  fs.readFileSync(path.join(__dirname, "..", "hold-press.json"), "utf8")
);
const subflowTemplate = subflowDefs.find((n) => n.type === "subflow");

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function uiButtonMsg(event, btnPath = "BTN1-6") {
  const originalData = {
    path: btnPath,
    event,
    type: "Button",
    value: "",
  };
  return {
    payload: { ...originalData },
    topic: "1",
    path: btnPath,
    buttonType: "Button",
    websocket: {
      tpID: "1",
      tpidWssCount: 1,
      userInfo: {},
      originalData,
    },
  };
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
    { id: "in1", type: "helper", z: "tab1", wires: [["hp1"]] },
    {
      id: "hp1",
      type: `subflow:${subflowTemplate.id}`,
      z: "tab1",
      env,
      wires: [["outTap"], ["outHold"], ["outRel"]],
    },
    { id: "outTap", type: "helper", z: "tab1" },
    { id: "outHold", type: "helper", z: "tab1" },
    { id: "outRel", type: "helper", z: "tab1" },
    { id: "stWatch", type: "status", z: "tab1", scope: ["hp1"], wires: [["outStatus"]] },
    { id: "outStatus", type: "helper", z: "tab1" },
  ];
}

function loadHoldPress(envOverrides = {}) {
  return new Promise((resolve) => {
    helper.load([functionNode, statusNode], makeTestFlow(envOverrides), () => {
      const tap = [];
      const hold = [];
      const released = [];
      const statuses = [];
      helper.getNode("outTap").on("input", (msg) => tap.push(msg));
      helper.getNode("outHold").on("input", (msg) => hold.push(msg));
      helper.getNode("outRel").on("input", (msg) => released.push(msg));
      helper.getNode("outStatus").on("input", (msg) => {
        if (msg.status && msg.status.text !== undefined) {
          statuses.push(msg.status.text);
        }
      });
      resolve({
        inNode: helper.getNode("in1"),
        tap,
        hold,
        released,
        statuses,
      });
    });
  });
}

describe("hold-press component subflow", function () {
  before(function (done) {
    helper.startServer(done);
  });

  after(function (done) {
    helper.stopServer(done);
  });

  afterEach(async function () {
    await helper.unload();
  });

  it("emits Tap when released before HOLD_MS and stays idle", async function () {
    const { inNode, tap, hold, released, statuses } = await loadHoldPress({
      HOLD_MS: 60,
      REPEAT_MS: 0,
      MAX_MS: 500,
    });
    await waitMs(20);
    assert.strictEqual(statuses[statuses.length - 1], "idle");

    inNode.send(uiButtonMsg("Push"));
    await waitMs(20);
    inNode.send(uiButtonMsg("Release"));
    await waitMs(60);

    assert.strictEqual(tap.length, 1);
    assert.strictEqual(tap[0].path, "BTN1-6");
    assert.strictEqual(hold.length, 0);
    assert.strictEqual(released.length, 0);
    assert.strictEqual(statuses[statuses.length - 1], "idle");
  });

  it("emits Hold once at HOLD_MS with no repeat when REPEAT_MS=0, then Released after hold", async function () {
    const { inNode, tap, hold, released, statuses } = await loadHoldPress({
      HOLD_MS: 45,
      REPEAT_MS: 0,
      MAX_MS: 500,
    });
    await waitMs(15);

    inNode.send(uiButtonMsg("Push"));
    await waitMs(35);
    assert.strictEqual(hold.length, 0);

    await waitMs(75);
    assert.strictEqual(hold.length, 1);
    assert.strictEqual(statuses[statuses.length - 1], "held");

    inNode.send(uiButtonMsg("Release"));
    await waitMs(20);

    assert.strictEqual(tap.length, 0);
    assert.strictEqual(hold.length, 1);
    assert.strictEqual(released.length, 1);
    assert.strictEqual(statuses[statuses.length - 1], "idle");
  });

  it("repeats Hold every REPEAT_MS while held and stops on Release", async function () {
    const { inNode, tap, hold, released, statuses } = await loadHoldPress({
      HOLD_MS: 40,
      REPEAT_MS: 30,
      MAX_MS: 500,
    });
    await waitMs(15);

    inNode.send(uiButtonMsg("Push"));
    await waitMs(125);
    inNode.send(uiButtonMsg("Release"));
    const countAtRelease = hold.length;
    await waitMs(80);

    assert.strictEqual(tap.length, 0);
    assert.ok(countAtRelease >= 3 && countAtRelease <= 4, `expected 3-4 holds, got ${countAtRelease}`);
    assert.strictEqual(hold.length, countAtRelease);
    assert.strictEqual(released.length, 1);
    assert.strictEqual(statuses[statuses.length - 1], "idle");
  });

  it("stops repeating at MAX_MS and behaves as released, ignoring late Release", async function () {
    const { inNode, tap, hold, released, statuses } = await loadHoldPress({
      HOLD_MS: 40,
      REPEAT_MS: 35,
      MAX_MS: 130,
    });
    await waitMs(15);

    inNode.send(uiButtonMsg("Push"));
    await waitMs(180);

    assert.strictEqual(tap.length, 0);
    assert.ok(hold.length >= 2 && hold.length <= 3, `expected 2-3 holds before MAX_MS, got ${hold.length}`);
    assert.strictEqual(released.length, 1);
    assert.strictEqual(statuses[statuses.length - 1], "idle");

    const countBeforeLateRelease = hold.length;
    inNode.send(uiButtonMsg("Release"));
    await waitMs(30);

    assert.strictEqual(tap.length, 0);
    assert.strictEqual(hold.length, countBeforeLateRelease);
    assert.strictEqual(released.length, 1);
  });

  it("ignores stray Release when idle", async function () {
    const { inNode, tap, hold, released } = await loadHoldPress({
      HOLD_MS: 40,
      REPEAT_MS: 0,
      MAX_MS: 500,
    });
    await waitMs(15);

    inNode.send(uiButtonMsg("Release"));
    await waitMs(25);

    assert.strictEqual(tap.length, 0);
    assert.strictEqual(hold.length, 0);
    assert.strictEqual(released.length, 0);
  });
});
