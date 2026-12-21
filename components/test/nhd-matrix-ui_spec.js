"use strict";

const assert = require("node:assert/strict");
const helper = require("node-red-node-test-helper");
const functionNode = require("@node-red/nodes/core/function/10-function.js");
const statusNode = require("@node-red/nodes/core/common/25-status.js");
const definitions = require("../nhd-matrix-ui.json");
const { NO_SEND_MARGIN_MS, wait, readEnvDefaults, createWaiter } = require("./wait_helpers");
const template = definitions.find(n => n.type === "subflow");
const DEFAULTS = readEnvDefaults(template);

helper.init(require.resolve("node-red"));

function envList(values) {
  const types = { IN_SLOTS: "num", OUT_SLOTS: "num", CLEAR_HOLD_MS: "num", EXPECT_TIMEOUT_MS: "num" };
  return Object.entries(values).map(([name, value]) => ({
    name,
    type: types[name] || "str",
    value: String(value),
  }));
}

async function loadMatrix(settings = {}, nhdState = null, prefix = "nhd") {
  const config = { ...DEFAULTS, ...settings };
  const fbPerEmit = config.IN_SLOTS + config.OUT_SLOTS + 4;
  const flow = [
    { id: "tab", type: "tab", label: "Test" },
    ...definitions,
    { id: "input", type: "helper", z: "tab", x: 100, y: 100, wires: [["ui"]] },
    {
      id: "ui",
      z: "tab",
      x: 240,
      y: 100,
      type: "subflow:" + template.id,
      env: envList(settings),
      wires: [["route"], ["clear"], ["feedback"]],
    },
    { id: "route", type: "helper", z: "tab", x: 420, y: 60, wires: [] },
    { id: "clear", type: "helper", z: "tab", x: 420, y: 100, wires: [] },
    { id: "feedback", type: "helper", z: "tab", x: 420, y: 140, wires: [] },
    { id: "watch", type: "status", z: "tab", x: 240, y: 200, scope: ["ui"], wires: [["statusOut"]] },
    { id: "statusOut", type: "helper", z: "tab", x: 420, y: 200, wires: [] },
  ];
  await helper.load([functionNode, statusNode], flow);

  const inNode = helper.getNode("input");
  if (nhdState !== null) {
    inNode.context().global.set(prefix, nhdState);
  }

  const received = { route: [], clear: [], feedback: [], byPath: {}, status: [] };
  const waiter = createWaiter();
  helper.getNode("route").on("input", msg => {
    received.route.push({ input: msg.input, output: msg.output, stream: msg.stream });
    waiter.notify();
  });
  helper.getNode("clear").on("input", msg => {
    received.clear.push({ output: msg.output, stream: msg.stream });
    waiter.notify();
  });
  helper.getNode("feedback").on("input", msg => {
    received.feedback.push({ path: msg.path, payload: { ...msg.payload } });
    received.byPath[msg.path] = { ...msg.payload };
    waiter.notify();
  });
  helper.getNode("statusOut").on("input", msg => {
    if (msg.status) {
      received.status.push({ fill: msg.status.fill, shape: msg.status.shape, text: msg.status.text });
      waiter.notify();
    }
  });

  function mark() {
    return {
      feedback: received.feedback.length,
      status: received.status.length,
      route: received.route.length,
      clear: received.clear.length,
    };
  }

  function waitForEmit(since, label, expected = {}) {
    const count = expected.count ?? 1;
    const minRoute = expected.route ?? 0;
    const minClear = expected.clear ?? 0;
    return waiter.waitFor(
      () =>
        received.feedback.length >= since.feedback + count * fbPerEmit &&
        received.status.length >= since.status + count &&
        received.route.length >= since.route + minRoute &&
        received.clear.length >= since.clear + minClear,
      label
    );
  }

  return { received, globalCtx: inNode.context().global, config, mark, waitForEmit };
}

function sendPanel(path, event = "Push") {
  const originalData = { path, event, type: "Button", value: "" };
  helper.getNode("input").send({ payload: JSON.stringify(originalData), path, websocket: { originalData } });
}

function sendRefresh(topic = "refresh") {
  helper.getNode("input").send({ topic, payload: true });
}

describe("nhd-matrix-ui component subflow", function () {
  this.timeout(10000);
  before(() => helper.startServer());
  after(() => helper.stopServer());
  afterEach(() => helper.unload());

  it("sorts numeric endpoints numerically and formats display labels including combined TRX", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: {
          "10": "IN10-AppleTV",
          "2": "IN2-Laptop",
          "1": "IN1-Media",
          "3": "IN3OUT6-BluRay-Lounge",
        },
        outputs: {
          "1": "OUT1-TL",
          "6": "IN3OUT6-BluRay-Lounge",
          "5": "OUT5",
        },
      },
      routes: {
        video: { out1: "in1", out5: "in3", out6: "null" },
      },
    };
    const { received, mark, waitForEmit } = await loadMatrix({ IN_SLOTS: 4, OUT_SLOTS: 4 }, state);
    const before = mark();
    sendRefresh();
    await waitForEmit(before, "initial sorted matrix feedback");

    assert.deepEqual(received.byPath.NHD_IN1, { status: 2, text1: "Media", text2: "IN1", value: "" });
    assert.deepEqual(received.byPath.NHD_IN2, { status: 1, text1: "Laptop", text2: "IN2", value: "" });
    assert.deepEqual(received.byPath.NHD_IN3, { status: 1, text1: "BluRay", text2: "IN3", value: "" });
    assert.deepEqual(received.byPath.NHD_IN4, { status: 1, text1: "AppleTV", text2: "IN10", value: "" });

    assert.deepEqual(received.byPath.NHD_OUT1, { status: 2, text1: "TL", text2: "Media", value: "" });
    assert.deepEqual(received.byPath.NHD_OUT2, { status: 1, text1: "OUT5", text2: "BluRay", value: "" });
    assert.deepEqual(received.byPath.NHD_OUT3, { status: 1, text1: "Lounge", text2: "Unrouted", value: "" });
    assert.deepEqual(received.byPath.NHD_OUT4, { status: 3, text1: "", text2: "", value: "" });

    assert.deepEqual(received.byPath.NHD_IN_UP, { status: 2, text1: "", text2: "1/1", value: "" });
    assert.deepEqual(received.byPath.NHD_IN_DN, { status: 2, text1: "", text2: "1/1", value: "" });
    assert.deepEqual(received.byPath.NHD_OUT_PREV, { status: 2, text1: "", text2: "1/1", value: "" });
    assert.deepEqual(received.byPath.NHD_OUT_NEXT, { status: 2, text1: "", text2: "1/1", value: "" });
    assert.deepEqual(received.status.at(-1), { fill: "green", shape: "dot", text: "IN1 | in 1/1 | out 1/1" });
  });

  it("pages inputs and outputs with clamping and updates arrow status", async () => {
    const inputs = {};
    const outputs = {};
    for (let i = 1; i <= 5; i++) inputs[String(i)] = "IN" + i + "-Src" + i;
    for (let i = 1; i <= 7; i++) outputs[String(i)] = "OUT" + i + "-Disp" + i;
    const { received, mark, waitForEmit } = await loadMatrix({ IN_SLOTS: 2, OUT_SLOTS: 3 }, { online: true, endpoints: { inputs, outputs }, routes: { video: {} } });

    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial paged matrix feedback");
    assert.equal(received.byPath.NHD_IN_UP.status, 2);
    assert.equal(received.byPath.NHD_IN_DN.status, 1);
    assert.equal(received.byPath.NHD_IN_DN.text2, "1/3");
    assert.equal(received.byPath.NHD_OUT_PREV.status, 2);
    assert.equal(received.byPath.NHD_OUT_NEXT.status, 1);
    assert.equal(received.byPath.NHD_OUT_NEXT.text2, "1/3");

    before = mark();
    sendPanel("NHD_IN_DN", "Push");
    sendPanel("NHD_IN_DN", "Release");
    sendPanel("NHD_OUT_NEXT", "Push");
    await waitForEmit(before, "page 2 feedback", { count: 2 });
    assert.equal(received.byPath.NHD_IN1.text2, "IN3");
    assert.equal(received.byPath.NHD_IN2.text2, "IN4");
    assert.equal(received.byPath.NHD_IN_UP.status, 1);
    assert.equal(received.byPath.NHD_IN_DN.status, 1);
    assert.equal(received.byPath.NHD_OUT1.text1, "Disp4");
    assert.equal(received.byPath.NHD_OUT_PREV.status, 1);
    assert.equal(received.byPath.NHD_OUT_NEXT.status, 1);

    before = mark();
    sendPanel("NHD_IN_DN", "Push");
    sendPanel("NHD_IN_DN", "Push");
    sendPanel("NHD_OUT_NEXT", "Push");
    sendPanel("NHD_OUT_NEXT", "Push");
    await waitForEmit(before, "clamped last page feedback", { count: 4 });
    assert.equal(received.byPath.NHD_IN1.text2, "IN5");
    assert.equal(received.byPath.NHD_IN2.status, 3);
    assert.equal(received.byPath.NHD_IN_DN.status, 2);
    assert.equal(received.byPath.NHD_IN_DN.text2, "3/3");
    assert.equal(received.byPath.NHD_OUT1.text1, "Disp7");
    assert.equal(received.byPath.NHD_OUT2.status, 3);
    assert.equal(received.byPath.NHD_OUT_NEXT.status, 2);

    before = mark();
    sendPanel("NHD_IN_UP", "Push");
    sendPanel("NHD_OUT_PREV", "Push");
    await waitForEmit(before, "page back to 2/3 feedback", { count: 2 });
    assert.equal(received.byPath.NHD_IN_UP.text2, "2/3");
    assert.equal(received.byPath.NHD_OUT_PREV.text2, "2/3");
  });

  it("routes on tap and clears on hold without cross-firing", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-PC", "2": "IN2-Cam" },
        outputs: { "1": "OUT1-Main", "2": "OUT2-Aux", "3": "OUT3-Conf" },
      },
      routes: { video: { out1: "in1", out2: "in2", out3: "null" } },
    };
    const { received, config, mark, waitForEmit } = await loadMatrix({ IN_SLOTS: 2, OUT_SLOTS: 2, CLEAR_HOLD_MS: 80 }, state);

    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial matrix feedback");
    before = mark();
    sendPanel("NHD_IN2", "Push");
    await waitForEmit(before, "IN2 selection feedback");
    assert.equal(received.byPath.NHD_IN2.status, 2);
    assert.equal(received.byPath.NHD_OUT2.status, 2);

    // Tap output 1 -> Route IN2 -> OUT1, never Clear
    before = mark();
    sendPanel("NHD_OUT1", "Push");
    await wait(25);
    sendPanel("NHD_OUT1", "Release");
    await waitForEmit(before, "OUT1 tap route output", { route: 1 });
    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.route, [{ input: 2, output: 1, stream: "all" }]);
    assert.deepEqual(received.clear, []);

    // Page to output 3 and hold -> Clear OUT3, release does not Route
    before = mark();
    sendPanel("NHD_OUT_NEXT", "Push");
    await waitForEmit(before, "output page 2 feedback");
    before = mark();
    sendPanel("NHD_OUT1", "Push");
    await waitForEmit(before, "OUT3 hold clear output", { clear: 1 });
    assert.deepEqual(received.clear, [{ output: 3, stream: "all" }]);
    sendPanel("NHD_OUT1", "Release");
    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.equal(received.route.length, 1);

    // Empty output slot does nothing
    sendPanel("NHD_OUT2", "Push");
    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_OUT2", "Release");
    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.equal(received.route.length, 1);
    assert.equal(received.clear.length, 1);
  });

  it("shows offline state and re-clamps when endpoints shrink", async () => {
    const state = {
      online: false,
      endpoints: {
        inputs: { "1": "IN1-A", "2": "IN2-B", "3": "IN3-C" },
        outputs: { "1": "OUT1-X" },
      },
      routes: { video: { out1: "in1" } },
    };
    const { received, globalCtx, mark, waitForEmit } = await loadMatrix({ IN_SLOTS: 2, OUT_SLOTS: 2 }, state);
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial offline matrix feedback");
    assert.equal(received.byPath.NHD_IN1.status, 1);
    assert.equal(received.byPath.NHD_OUT1.status, 1);
    assert.equal(received.byPath.NHD_OUT1.text2, "Offline");
    assert.equal(received.status.at(-1).fill, "red");

    // Select IN3 on page 2, then shrink inputs to just IN1
    before = mark();
    sendPanel("NHD_IN_DN", "Push");
    sendPanel("NHD_IN1", "Push");
    await waitForEmit(before, "IN3 selection on page 2", { count: 2 });
    assert.equal(received.status.at(-1).text, "IN3 | in 2/2 | out 1/1");

    globalCtx.set("nhd", {
      online: true,
      endpoints: { inputs: { "1": "IN1-A" }, outputs: { "1": "OUT1-X" } },
      routes: { video: { out1: "in1" } },
    });
    before = mark();
    sendRefresh("nhd.endpointsOnline");
    await waitForEmit(before, "re-clamped feedback after endpoint shrink");
    assert.equal(received.status.at(-1).text, "IN1 | in 1/1 | out 1/1");
    assert.equal(received.byPath.NHD_IN1.status, 2);
  });

  it("respects custom PREFIX and PATH_PREFIX and clears timers on unload", async () => {
    const state = {
      online: true,
      endpoints: { inputs: { "1": "IN1-Main" }, outputs: { "1": "OUT1-TV" } },
      routes: { video: {} },
    };
    const { received, config, mark, waitForEmit } = await loadMatrix(
      { PREFIX: "nhd2", PATH_PREFIX: "MAT2", CLEAR_HOLD_MS: 80 },
      state,
      "nhd2"
    );
    const before = mark();
    sendRefresh();
    await waitForEmit(before, "custom prefix feedback");
    assert.equal(received.byPath.MAT2_IN1.text1, "Main");
    assert.equal(received.byPath.MAT2_OUT1.text1, "TV");

    sendPanel("MAT2_OUT1", "Push");
    await helper.unload();
    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, []);
  });

  it("excludes video wall outputs automatically and honors EXCLUDE_OUTPUTS", async () => {
    const { received, mark, waitForEmit } = await loadMatrix({ EXCLUDE_OUTPUTS: "4" }, {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-Media" },
        outputs: { "1": "OUT1-TL", "2": "OUT2-TR", "3": "OUT3-BL", "4": "OUT4-BR", "5": "OUT5" },
      },
      routes: { video: {} },
      videowallOutputs: { "1": true, "2": true },
    });
    const before = mark();
    sendRefresh();
    await waitForEmit(before, "excluded video wall outputs feedback");
    assert.equal(received.byPath.NHD_OUT1.text1, "BL");
    assert.equal(received.byPath.NHD_OUT2.text1, "OUT5");
    assert.equal(received.byPath.NHD_OUT3.status, 3);
  });

  describe("1.3.0 active Logical Screen exclusion", function () {
    const wallState = active => ({
      online: true,
      endpoints: {
        inputs: { "1": "IN1-Media" },
        outputs: { "1": "OUT1-TL", "2": "OUT2-TR", "3": "OUT3-BL", "4": "OUT4-BR", "5": "OUT5-Lobby" },
      },
      routes: { video: {} },
      videowallOutputs: { "1": true, "2": true, "3": true, "4": true },
      videowalls: {
        MainWall: {
          scenes: ["Combined", "Split", "Hybrid"],
          active,
          lscreens: { Combined_Full: "in1", Hybrid_TopTwo: "in1" },
          outputs: { "1": true, "2": true, "3": true, "4": true },
          lscreenOutputs: {
            Combined_Full: { "1": true, "2": true, "3": true, "4": true },
            Hybrid_TopTwo: { "1": true, "2": true },
          },
        },
      },
    });

    async function outputLabels(active) {
      const { received, mark, waitForEmit } = await loadMatrix({ OUT_SLOTS: 6 }, wallState(active));
      const before = mark();
      sendRefresh();
      await waitForEmit(before, "filtered output label feedback");
      const labels = [];
      for (let s = 1; s <= 6; s++) {
        const fb = received.byPath["NHD_OUT" + s];
        if (fb.status !== 3) labels.push(fb.text1);
      }
      return labels;
    }

    it("hides every wall decoder while a Combined scene covers them", async () => {
      assert.deepEqual(await outputLabels({ type: "scene", name: "Combined" }), ["Lobby"]);
    });

    it("shows every wall decoder in a Split scene with no Logical Screens", async () => {
      assert.deepEqual(await outputLabels({ type: "scene", name: "Split" }), ["TL", "TR", "BL", "BR", "Lobby"]);
    });

    it("hides only the decoders a hybrid scene's Logical Screen covers", async () => {
      assert.deepEqual(await outputLabels({ type: "scene", name: "Hybrid" }), ["BL", "BR", "Lobby"]);
    });

    it("hides every wall decoder while the active scene is unknown", async () => {
      assert.deepEqual(await outputLabels(undefined), ["Lobby"]);
    });

    it("hides every wall decoder while a matching Logical Screen has no known decoders", async () => {
      const state = wallState({ type: "scene", name: "Hybrid" });
      delete state.videowalls.MainWall.lscreenOutputs.Hybrid_TopTwo;
      const { received, mark, waitForEmit } = await loadMatrix({ OUT_SLOTS: 6 }, state);
      const before = mark();
      sendRefresh();
      await waitForEmit(before, "filtered feedback with unknown Logical Screen outputs");
      assert.equal(received.byPath.NHD_OUT1.text1, "Lobby");
      assert.equal(received.byPath.NHD_OUT2.status, 3);
    });

    it("falls back to videowallOutputs for a wall without per-wall decoders", async () => {
      const state = wallState(undefined);
      delete state.videowalls.MainWall.outputs;
      delete state.videowalls.MainWall.lscreenOutputs;
      const { received, mark, waitForEmit } = await loadMatrix({ OUT_SLOTS: 6 }, state);
      const before = mark();
      sendRefresh();
      await waitForEmit(before, "fallback videowallOutputs feedback");
      assert.equal(received.byPath.NHD_OUT1.text1, "Lobby");
      assert.equal(received.byPath.NHD_OUT2.status, 3);
    });

    it("shows wall decoders when EXCLUDE_VW_OUTPUTS is false", async () => {
      const { received, mark, waitForEmit } = await loadMatrix({ OUT_SLOTS: 6, EXCLUDE_VW_OUTPUTS: "false" }, wallState({ type: "scene", name: "Combined" }));
      const before = mark();
      sendRefresh();
      await waitForEmit(before, "unfiltered feedback with EXCLUDE_VW_OUTPUTS=false");
      assert.equal(received.byPath.NHD_OUT1.text1, "TL");
      assert.equal(received.byPath.NHD_OUT5.text1, "Lobby");
    });
  });

  it("emits instant optimistic feedback on tap and hold, clears on confirmation, and reverts on timeout", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-PC", "2": "IN2-Cam" },
        outputs: { "1": "OUT1-Main", "2": "OUT2-Aux" },
      },
      routes: { video: { out1: "in1", out2: "in2" } },
    };
    const { received, globalCtx, config, mark, waitForEmit } = await loadMatrix(
      { IN_SLOTS: 2, OUT_SLOTS: 2, CLEAR_HOLD_MS: 50, EXPECT_TIMEOUT_MS: 120 },
      state
    );

    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial matrix feedback");
    before = mark();
    sendPanel("NHD_IN2", "Push");
    await waitForEmit(before, "IN2 selection feedback");
    assert.equal(received.byPath.NHD_OUT1.text2, "PC");
    assert.equal(received.byPath.NHD_OUT1.status, 1);

    // 1. Tap OUT1 -> instant optimistic feedback before any device refresh
    before = mark();
    sendPanel("NHD_OUT1", "Push");
    await wait(15);
    sendPanel("NHD_OUT1", "Release");
    await waitForEmit(before, "optimistic OUT1 route feedback", { route: 1 });
    assert.deepEqual(received.route, [{ input: 2, output: 1, stream: "all" }]);
    assert.equal(received.byPath.NHD_OUT1.text2, "Cam");
    assert.equal(received.byPath.NHD_OUT1.status, 2);

    // Unrelated refresh while device still reports in1 keeps optimistic state
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "unrelated nhd.routes refresh");
    assert.equal(received.byPath.NHD_OUT1.text2, "Cam");
    assert.equal(received.byPath.NHD_OUT1.status, 2);

    // Timeout expires without confirmation -> reverts to device truth (in1 / PC)
    before = mark();
    await waitForEmit(before, "OUT1 timeout reversion");
    assert.equal(received.byPath.NHD_OUT1.text2, "PC");
    assert.equal(received.byPath.NHD_OUT1.status, 1);

    // 2. Tap OUT1 again and confirm early via global.nhd update
    before = mark();
    sendPanel("NHD_OUT1", "Push");
    await wait(15);
    sendPanel("NHD_OUT1", "Release");
    await waitForEmit(before, "second optimistic OUT1 route feedback", { route: 1 });
    assert.equal(received.byPath.NHD_OUT1.text2, "Cam");
    assert.equal(received.byPath.NHD_OUT1.status, 2);

    const updated = {
      ...state,
      routes: { video: { out1: "in2", out2: "in2" } },
    };
    globalCtx.set("nhd", updated);
    const fbCountBeforeConfirm = received.feedback.length;
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "route confirmation refresh");
    const fbCountAfterConfirm = received.feedback.length;
    assert.ok(fbCountAfterConfirm > fbCountBeforeConfirm);
    assert.equal(received.byPath.NHD_OUT1.text2, "Cam");

    // Wait past EXPECT_TIMEOUT_MS -> no timeout re-emission because confirmation cleared timer
    await wait(config.EXPECT_TIMEOUT_MS + NO_SEND_MARGIN_MS);
    assert.equal(received.feedback.length, fbCountAfterConfirm);

    // 3. Hold OUT2 to clear -> instant optimistic "Unrouted", then reverts on timeout
    before = mark();
    sendPanel("NHD_OUT2", "Push");
    await waitForEmit(before, "OUT2 hold clear output", { clear: 1 });
    assert.deepEqual(received.clear, [{ output: 2, stream: "all" }]);
    assert.equal(received.byPath.NHD_OUT2.text2, "Unrouted");
    assert.equal(received.byPath.NHD_OUT2.status, 1);
    sendPanel("NHD_OUT2", "Release");

    before = mark();
    await waitForEmit(before, "OUT2 timeout reversion");
    assert.equal(received.byPath.NHD_OUT2.text2, "Cam");
    assert.equal(received.byPath.NHD_OUT2.status, 2);
  });
});
