"use strict";

const assert = require("node:assert/strict");
const helper = require("node-red-node-test-helper");
const functionNode = require("@node-red/nodes/core/function/10-function.js");
const statusNode = require("@node-red/nodes/core/common/25-status.js");
const definitions = require("../lock-screen.json");
const template = definitions.find(n => n.type === "subflow");

helper.init(require.resolve("node-red"));

function properties(values) {
  return Object.entries(values).map(([name, value]) => ({
    name,
    type: ({ PIN: "env", MASK: "bool", MAX_TRIES: "num" })[name] || "str",
    value: String(value),
  }));
}

async function loadLocks(instances = [{}], pins = { LOCK1_PIN: "1234" }) {
  const flow = [
    { id: "tab", type: "tab", label: "Test", env: properties(pins) },
    ...definitions,
    { id: "input", type: "helper", z: "tab", x: 100, y: 100, wires: [instances.map((_, i) => "lock" + i)] },
    { id: "watch", z: "tab", x: 200, y: 200, type: "status", scope: ["lock0"], wires: [["lock0status"]] },
  ];
  const outputs = ["display", "page", "event", "status"];
  instances.forEach((settings, i) => {
    const id = "lock" + i;
    flow.push(
      { id, z: "tab", x: 100, y: 100, type: "subflow:" + template.id, env: properties(settings),
        wires: [[id + "display"], [id + "page"], [id + "event"]] },
      ...outputs.map(name => ({ id: id + name, type: "helper", z: "tab", x: 100, y: 100, wires: [] }))
    );
  });
  await helper.load([functionNode, statusNode], flow);
  return instances.map((_, i) => {
    const received = { display: [], page: [], event: [], status: [] };
    for (const name of outputs) {
      helper.getNode("lock" + i + name).on("input", msg => {
        received[name].push(msg.status?.text ?? msg.topic ?? { ...msg.payload });
      });
    }
    return received;
  });
}

function key(path, event = "Push") {
  const originalData = { path, event, type: "Button", value: "" };
  helper.getNode("input").send({ payload: JSON.stringify(originalData), path, websocket: { originalData } });
}

async function press(...keys) {
  for (const k of keys) key("LOCK1_" + k);
  await new Promise(resolve => setTimeout(resolve, 20));
}

function display(text1 = "", text2 = "") {
  return { status: 1, text1, text2, value: "" };
}

describe("lock-screen component subflow", function () {
  before(() => helper.startServer());
  after(() => helper.stopServer());
  afterEach(() => helper.unload());

  it("masks each digit and clears the display on unlock", async function () {
    const [lock] = await loadLocks([{ UNLOCK_PAGE: "P4" }]);
    await press("K1", "K2", "K3", "K4", "ENTER");
    assert.deepEqual(lock.display, ["•", "••", "•••", "••••", ""].map(text => display(text)));
    assert.deepEqual(lock.page, [{ ...display(), page: "P4" }]);
    assert.deepEqual(lock.event, ["unlocked"]);
  });

  it("ignores a press that carries its path and event only in msg.payload", async function () {
    const [lock] = await loadLocks();
    helper.getNode("input").send({ payload: { path: "LOCK1_K1", event: "Push" } });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(lock.display, []);
  });

  const wrong = ["K9", "K9", "K9", "K9", "ENTER"];

  it("counts wrong entries and resets strikes on unlock", async function () {
    const [lock] = await loadLocks();
    await press(...wrong, ...wrong);
    assert.deepEqual(lock.display[4], display("", "Wrong PIN, 2 left"));
    assert.deepEqual(lock.display[5], display("•"));
    assert.deepEqual(lock.display[9], display("", "Wrong PIN, 1 left"));
    assert.deepEqual(lock.page, []);
    await press("K1", "K2", "K3", "K4", "ENTER", ...wrong);
    assert.deepEqual(lock.event, ["wrong", "wrong", "unlocked", "wrong"]);
    assert.deepEqual(lock.display.at(-1), display("", "Wrong PIN, 2 left"));
  });

  it("returns home after three strikes and starts a fresh count", async function () {
    const [lock] = await loadLocks([{ RETURN_PAGE: "P6" }]);
    await press(...wrong, ...wrong, ...wrong, ...wrong);
    assert.deepEqual(lock.event, ["wrong", "wrong", "lockout", "wrong"]);
    assert.deepEqual(lock.display[14], display());
    assert.deepEqual(lock.page, [{ ...display(), page: "P6" }]);
    assert.deepEqual(lock.display.at(-1), display("", "Wrong PIN, 2 left"));
  });

  it("deletes the last digit and shows digits only with MASK=false", async function () {
    const [lock] = await loadLocks([{ MASK: false }]);
    await press("K1", "K7", "DEL", "K2", "K3", "K4", "ENTER");
    assert.deepEqual(lock.display.slice(0, 3), [display("1"), display("17"), display("1")]);
    assert.deepEqual(lock.event, ["unlocked"]);
  });

  it("ignores short Enter and any digit past the fourth", async function () {
    const [lock] = await loadLocks([{ MAX_TRIES: 1 }]);
    await press("K1", "ENTER", "K2", "K3", "K4", "K9", "ENTER", ...wrong);
    assert.equal(lock.display.length, 10);
    assert.deepEqual(lock.event, ["unlocked", "lockout"]);
  });

  it("ignores releases, other prefixes, and unknown keys", async function () {
    const [lock] = await loadLocks();
    key("LOCK2_K9");
    key("LOCK1_K1", "Release");
    await press("K0", "K11", "PIN", "K1", "K2", "K3", "K4", "ENTER");
    assert.equal(lock.display.length, 5);
    assert.deepEqual(lock.event, ["unlocked"]);
  });

  it("reports invalid PIN configuration and refuses Enter", async function () {
    const [lock] = await loadLocks([{}], { LOCK1_PIN: "1230" });
    await press(...wrong, ...wrong, ...wrong);
    assert.ok(lock.status.includes("PIN config error"));
    assert.deepEqual(lock.event, []);
    assert.deepEqual(lock.page, []);
  });

  it("resolves the PIN in the process environment without a tab setting", async function () {
    process.env.LOCK_TEST_PIN = "9999";
    try {
      const [lock] = await loadLocks([{ PIN: "${LOCK_TEST_PIN}" }], {});
      await press(...wrong);
      assert.deepEqual(lock.event, ["unlocked"]);
    } finally {
      delete process.env.LOCK_TEST_PIN;
    }
  });

  it("keeps entries, PINs, and strikes separate on a shared input", async function () {
    const [one, two] = await loadLocks([
      { UNLOCK_PAGE: "P4" },
      { LOCK: "2", PIN: "${LOCK2_PIN}", UNLOCK_PAGE: "P5" },
    ], { LOCK1_PIN: "1234", LOCK2_PIN: "5678" });
    await press(...wrong, "K1", "K2");
    for (const k of [...wrong, "K5", "K6", "K7", "K8", "ENTER"]) key("LOCK2_" + k);
    await press("K3", "K4", "ENTER");
    for (const lock of [one, two]) {
      assert.deepEqual(lock.display[4], display("", "Wrong PIN, 2 left"));
      assert.deepEqual(lock.event, ["wrong", "unlocked"]);
    }
    assert.deepEqual(one.page, [{ ...display(), page: "P4" }]);
    assert.deepEqual(two.page, [{ ...display(), page: "P5" }]);
  });
});
