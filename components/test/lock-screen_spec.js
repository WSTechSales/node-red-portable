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

  const wrong = Array(4).fill("K9");
  const correct = ["K1", "K2", "K3", "K4"];
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const last = lock => lock.display.at(-1);
  const error = text1 => ({ ...display(text1), status: 2 });

  it("submits digit four, restores the prompt and resets strikes", async () => {
    const [lock] = await loadLocks([{ PROMPT: "Code" }]);
    await press(...wrong, ...correct, ...wrong);
    assert.deepEqual(lock.display.slice(-8, -4), ["•", "••", "•••", "Code"].map(t => display(t)));
    assert.deepEqual(lock.page, [{ ...display("Code"), page: "P3" }]);
    assert.deepEqual(last(lock), error("Wrong PIN, 2 left"));
  });

  it("ignores the home display self-flip without disturbing a partial PIN", async () => {
    const [lock] = await loadLocks([{ RETURN_PAGE: "", LOCK_PAGE: "P1" }]);
    await press("K1");
    const count = lock.display.length;
    await press("PIN");
    assert.equal(lock.display.length, count);
    assert.deepEqual(lock.page, []);
    assert.deepEqual(lock.event, []);
    await press("K2", "K3", "K4");
    assert.deepEqual(lock.event, ["unlocked"]);
  });

  it("ignores payload-only presses, unknown keys and digit releases", async () => {
    const [lock] = await loadLocks();
    helper.getNode("input").send({ payload: { path: "LOCK1_K1", event: "Push" } });
    key("LOCK1_K2", "Release");
    await press("K10", "ENTER", "K1");
    assert.deepEqual(last(lock), display("•"));
  });

  it("accepts digit 0 in PINs and keypad entry", async () => {
    const [lock] = await loadLocks([{ MASK: false }], { LOCK1_PIN: "0120" });
    await press("K0", "K1", "K2", "K0");
    assert.deepEqual(lock.event, ["unlocked"]);
    assert.deepEqual(lock.page, [{ ...display("Enter PIN"), page: "P3" }]);
  });

  it("deletes on tap and clears before release on hold", async () => {
    const [lock] = await loadLocks([{ MASK: false, HOLD_MS: 90 }]);
    await press("K1", "K2", "K3", "DEL");
    assert.equal(last(lock).text1, "123");
    key("LOCK1_DEL", "Release");
    await wait(20);
    assert.equal(last(lock).text1, "12");
    await press("DEL");
    await wait(110);
    assert.equal(last(lock).text1, "Enter PIN");
    key("LOCK1_DEL", "Release");
    await press("K1", "DEL");
    key("LOCK1_DEL", "Release");
    await wait(20);
    assert.deepEqual(last(lock), display("Enter PIN"));
  });

  it("clears idle errors and entries while retaining strikes", async () => {
    const [lock] = await loadLocks([{ CLEAR_MS: 60 }]);
    for (const keys of [wrong, ["K1"]]) {
      await press(...keys);
      await wait(70);
      assert.deepEqual(last(lock), display("Enter PIN"));
    }
    await press(...wrong);
    assert.deepEqual(last(lock), error("Wrong PIN, 1 left"));
  });

  for (const parent of ["", "P7"]) {
    it("handles Back and Relock with RETURN_PAGE=" + parent, async () => {
      const [lock] = await loadLocks([{ RETURN_PAGE: parent, LOCK_PAGE: "P6", CLEAR_MS: 0 }]);
      await press("K1", "BACK");
      assert.equal(last(lock).text1, parent ? "Enter PIN" : "•");
      await press("RELOCK");
      assert.deepEqual(lock.event, parent ? ["back", "relock"] : ["relock"]);
      assert.deepEqual(lock.page.map(p => p.page), parent ? [parent, parent] : ["P6"]);
      assert.deepEqual(last(lock), display("Enter PIN"));
    });

    it("counts down, ignores keys and resets strikes with RETURN_PAGE=" + parent, async () => {
      const [lock] = await loadLocks([{ RETURN_PAGE: parent, LOCKOUT_MS: 1400 }]);
      await press(...wrong, ...wrong, ...wrong, ...correct, "BACK", "RELOCK");
      assert.deepEqual(last(lock), error("Too many tries, wait 2 s"));
      assert.deepEqual(lock.event, ["wrong", "wrong", "lockout"]);
      assert.deepEqual(lock.page.map(p => p.page), parent ? [parent] : []);
      await wait(1050);
      assert.deepEqual(last(lock), error("Too many tries, wait 1 s"));
      await wait(400);
      assert.deepEqual(last(lock), display("Enter PIN"));
      await press(...wrong);
      assert.deepEqual(last(lock), error("Wrong PIN, 2 left"));
    });
  }
  it("reports invalid PIN configuration and blocks input", async function () {
    const [lock] = await loadLocks([{}], { LOCK1_PIN: "123a" });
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
    for (const k of [...wrong, "K5", "K6", "K7", "K8"]) key("LOCK2_" + k);
    await press("K3", "K4");
    for (const lock of [one, two]) {
      assert.deepEqual(lock.display.find(d => d.status === 2), error("Wrong PIN, 2 left"));
      assert.deepEqual(lock.event, ["wrong", "unlocked"]);
    }
    assert.deepEqual(one.page, [{ ...display("Enter PIN"), page: "P4" }]);
    assert.deepEqual(two.page, [{ ...display("Enter PIN"), page: "P5" }]);
  });

  it("reopens UNLOCK_PAGE on OPEN while unlocked and stops after RELOCK", async () => {
    const [lock] = await loadLocks([{ RETURN_PAGE: "P1", LOCK_PAGE: "P2", UNLOCK_PAGE: "P3" }]);
    await press("OPEN");
    assert.deepEqual(lock.event, []);
    assert.deepEqual(lock.page, []);

    await press(...correct);
    assert.deepEqual(lock.event, ["unlocked"]);
    assert.deepEqual(lock.page.map(p => p.page), ["P3"]);

    await press("BACK");
    assert.deepEqual(lock.event, ["unlocked", "back"]);
    assert.deepEqual(lock.page.map(p => p.page), ["P3", "P1"]);

    key("LOCK1_OPEN", "Release");
    await wait(20);
    assert.deepEqual(lock.event, ["unlocked", "back"]);

    await press("OPEN");
    assert.deepEqual(lock.event, ["unlocked", "back", "opened"]);
    assert.deepEqual(lock.page.map(p => p.page), ["P3", "P1", "P3"]);

    await press("RELOCK");
    assert.deepEqual(lock.event, ["unlocked", "back", "opened", "relock"]);
    assert.deepEqual(lock.page.map(p => p.page), ["P3", "P1", "P3", "P1"]);

    await press("OPEN");
    assert.deepEqual(lock.event, ["unlocked", "back", "opened", "relock"]);
    assert.deepEqual(lock.page.map(p => p.page), ["P3", "P1", "P3", "P1"]);
  });
});
