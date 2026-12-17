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
  fs.readFileSync(path.join(__dirname, "..", "watchdog.json"), "utf8")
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
    { id: "in1", type: "helper", z: "tab1", x: 100, y: 100, wires: [["wd1"]] },
    {
      id: "wd1",
      type: `subflow:${subflowTemplate.id}`,
      z: "tab1",
      x: 260,
      y: 100,
      env,
      wires: [["outOffline"], ["outOnline"]],
    },
    { id: "outOffline", type: "helper", z: "tab1", x: 440, y: 80, wires: [] },
    { id: "outOnline", type: "helper", z: "tab1", x: 440, y: 130, wires: [] },
    { id: "stWatch", type: "status", z: "tab1", x: 260, y: 200, scope: ["wd1"], wires: [["outStatus"]] },
    { id: "outStatus", type: "helper", z: "tab1", x: 440, y: 200, wires: [] },
  ];
}

function loadWatchdog(envOverrides = {}) {
  return new Promise((resolve, reject) => {
    helper.load([functionNode, statusNode], makeTestFlow(envOverrides), (err) => {
      if (err) return reject(err);
      const offline = [];
      const online = [];
      const statuses = [];
      helper.getNode("outOffline").on("input", (msg) => offline.push(msg.payload));
      helper.getNode("outOnline").on("input", (msg) => online.push(msg.payload));
      helper.getNode("outStatus").on("input", (msg) => {
        if (msg.status && msg.status.text !== undefined) {
          statuses.push({
            fill: msg.status.fill,
            shape: msg.status.shape,
            text: msg.status.text,
          });
        }
      });
      resolve({
        inNode: helper.getNode("in1"),
        offline,
        online,
        statuses,
      });
    });
  });
}

describe("watchdog component subflow", function () {
  before(function (done) {
    helper.startServer(done);
  });

  after(function (done) {
    helper.stopServer(done);
  });

  afterEach(async function () {
    await helper.unload();
  });

  it("shows waiting before first reply, then emits Back online once on first reply", async function () {
    const { inNode, offline, online, statuses } = await loadWatchdog({ TIMEOUT_MS: 120 });
    await waitMs(20);

    assert.deepStrictEqual(statuses[statuses.length - 1], {
      fill: "grey",
      shape: "ring",
      text: "waiting",
    });
    assert.strictEqual(offline.length, 0);
    assert.strictEqual(online.length, 0);

    inNode.send({ payload: "OK" });
    await waitMs(20);

    assert.deepStrictEqual(online, [true]);
    assert.deepStrictEqual(statuses[statuses.length - 1], {
      fill: "green",
      shape: "dot",
      text: "online",
    });

    inNode.send({ payload: "OK" });
    await waitMs(20);
    assert.deepStrictEqual(online, [true]);
    assert.strictEqual(offline.length, 0);
  });

  it("emits Offline once after TIMEOUT_MS with no input and updates status", async function () {
    const { offline, online, statuses } = await loadWatchdog({ TIMEOUT_MS: 70 });
    await waitMs(20);
    assert.strictEqual(statuses[statuses.length - 1].text, "waiting");

    await waitMs(80);
    assert.deepStrictEqual(offline, [false]);
    assert.strictEqual(online.length, 0);
    assert.deepStrictEqual(statuses[statuses.length - 1], {
      fill: "red",
      shape: "ring",
      text: "offline \u2013 no reply 0.07 s",
    });

    await waitMs(120);
    assert.deepStrictEqual(offline, [false]);
  });

  it("keeps device online when replies arrive within TIMEOUT_MS", async function () {
    const { inNode, offline, online, statuses } = await loadWatchdog({ TIMEOUT_MS: 90 });
    await waitMs(20);

    inNode.send({ payload: "r1" });
    await waitMs(50);
    inNode.send({ payload: "r2" });
    await waitMs(50);
    inNode.send({ payload: "r3" });
    await waitMs(50);

    assert.strictEqual(offline.length, 0);
    assert.deepStrictEqual(online, [true]);
    assert.strictEqual(statuses[statuses.length - 1].text, "online");
  });

  it("emits Back online on next reply after going offline and goes offline again if silent", async function () {
    const { inNode, offline, online, statuses } = await loadWatchdog({ TIMEOUT_MS: 70 });
    await waitMs(15);

    inNode.send({ payload: "r1" });
    await waitMs(20);
    assert.deepStrictEqual(online, [true]);
    assert.strictEqual(statuses[statuses.length - 1].text, "online");

    await waitMs(85);
    assert.deepStrictEqual(offline, [false]);
    assert.strictEqual(statuses[statuses.length - 1].text, "offline \u2013 no reply 0.07 s");

    await waitMs(90);
    assert.deepStrictEqual(offline, [false]);

    inNode.send({ payload: "r2" });
    await waitMs(20);
    assert.deepStrictEqual(online, [true, true]);
    assert.strictEqual(statuses[statuses.length - 1].text, "online");

    await waitMs(85);
    assert.deepStrictEqual(offline, [false, false]);
    assert.deepStrictEqual(statuses[statuses.length - 1], {
      fill: "red",
      shape: "ring",
      text: "offline \u2013 no reply 0.07 s",
    });
  });

  describe("socket lost input", function () {
    const lost = { topic: "socket lost" };

    it("emits Offline once when socket is lost while online, then ignores repeats", async function () {
      const { inNode, offline, online, statuses } = await loadWatchdog({ TIMEOUT_MS: 500 });
      await waitMs(15);
      inNode.send({ payload: "r1" });
      await waitMs(20);
      assert.deepStrictEqual(online, [true]);

      inNode.send({ ...lost });
      await waitMs(20);
      assert.deepStrictEqual(offline, [false]);
      assert.deepStrictEqual(statuses[statuses.length - 1], {
        fill: "red",
        shape: "ring",
        text: "offline \u2013 socket lost",
      });

      inNode.send({ ...lost });
      inNode.send({ ...lost });
      await waitMs(20);
      assert.deepStrictEqual(offline, [false]);
      assert.deepStrictEqual(online, [true]);
    });

    it("emits Back online on the first reply after a socket drop, well inside TIMEOUT_MS", async function () {
      const { inNode, offline, online, statuses } = await loadWatchdog({ TIMEOUT_MS: 500 });
      await waitMs(15);
      inNode.send({ payload: "r1" });
      inNode.send({ ...lost });
      await waitMs(20);
      assert.deepStrictEqual(offline, [false]);

      inNode.send({ payload: "r2" });
      await waitMs(20);
      assert.deepStrictEqual(online, [true, true]);
      assert.strictEqual(statuses[statuses.length - 1].text, "online");
    });

    it("does not time out again while offline from socket loss", async function () {
      const { inNode, offline } = await loadWatchdog({ TIMEOUT_MS: 60 });
      await waitMs(15);
      inNode.send({ payload: "r1" });
      inNode.send({ ...lost });
      await waitMs(150);
      assert.deepStrictEqual(offline, [false]);
    });

    it("goes offline on socket lost while still waiting after deploy, and recovers on a reply", async function () {
      const { inNode, offline, online, statuses } = await loadWatchdog({ TIMEOUT_MS: 500 });
      await waitMs(15);
      inNode.send({ ...lost });
      await waitMs(20);
      assert.deepStrictEqual(offline, [false]);
      assert.strictEqual(statuses[statuses.length - 1].text, "offline \u2013 socket lost");

      inNode.send({ payload: "r1" });
      await waitMs(20);
      assert.deepStrictEqual(online, [true]);
    });

    it("keeps the no-reply timer path after a recovery from socket loss", async function () {
      const { inNode, offline, online, statuses } = await loadWatchdog({ TIMEOUT_MS: 70 });
      await waitMs(15);
      inNode.send({ payload: "r1" });
      inNode.send({ ...lost });
      inNode.send({ payload: "r2" });
      await waitMs(20);
      assert.deepStrictEqual(offline, [false]);
      assert.deepStrictEqual(online, [true, true]);

      await waitMs(100);
      assert.deepStrictEqual(offline, [false, false]);
      assert.strictEqual(statuses[statuses.length - 1].text, "offline \u2013 no reply 0.07 s");
    });
  });
});
