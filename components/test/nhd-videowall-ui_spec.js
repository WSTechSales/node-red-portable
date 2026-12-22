"use strict";

const assert = require("node:assert/strict");
const helper = require("node-red-node-test-helper");
const functionNode = require("@node-red/nodes/core/function/10-function.js");
const statusNode = require("@node-red/nodes/core/common/25-status.js");
const definitions = require("../nhd-videowall-ui.json");
const { NO_SEND_MARGIN_MS, wait, readEnvDefaults, createWaiter } = require("./wait_helpers");
const template = definitions.find(n => n.type === "subflow");
const DEFAULTS = readEnvDefaults(template);

helper.init(require.resolve("node-red"));

const NUM_ENV = ["WALL_SLOTS", "SCENE_SLOTS", "TARGET_SLOTS", "SRC_SLOTS", "HOLD_MS", "EXPECT_TIMEOUT_MS"];

function envList(values) {
  return Object.entries(values).map(([name, value]) => ({
    name,
    type: NUM_ENV.includes(name) ? "num" : "str",
    value: String(value),
  }));
}

async function loadVideowall(settings = {}, nhdState = null, prefix = "nhd") {
  const config = { ...DEFAULTS, ...settings };
  const fbPerEmit = config.WALL_SLOTS + config.SCENE_SLOTS + config.TARGET_SLOTS + config.SRC_SLOTS + 8;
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
      wires: [["sceneOut"], ["lscreenOut"], ["routeOut"], ["clearOut"], ["feedback"]],
    },
    { id: "sceneOut", type: "helper", z: "tab", x: 420, y: 40, wires: [] },
    { id: "lscreenOut", type: "helper", z: "tab", x: 420, y: 80, wires: [] },
    { id: "routeOut", type: "helper", z: "tab", x: 420, y: 120, wires: [] },
    { id: "clearOut", type: "helper", z: "tab", x: 420, y: 160, wires: [] },
    { id: "feedback", type: "helper", z: "tab", x: 420, y: 200, wires: [] },
    { id: "watch", type: "status", z: "tab", x: 240, y: 260, scope: ["ui"], wires: [["statusOut"]] },
    { id: "statusOut", type: "helper", z: "tab", x: 420, y: 260, wires: [] },
  ];
  await helper.load([functionNode, statusNode], flow);

  const inNode = helper.getNode("input");
  if (nhdState !== null) {
    inNode.context().global.set(prefix, nhdState);
  }

  const received = { scene: [], lscreen: [], route: [], clear: [], feedback: [], byPath: {}, pages: [], status: [] };
  const waiter = createWaiter();
  helper.getNode("sceneOut").on("input", msg => {
    received.scene.push({ wall: msg.wall, scene: msg.scene });
    waiter.notify();
  });
  helper.getNode("lscreenOut").on("input", msg => {
    received.lscreen.push({ wall: msg.wall, scene: msg.scene, lscreen: msg.lscreen, input: msg.input });
    waiter.notify();
  });
  helper.getNode("routeOut").on("input", msg => {
    received.route.push({ input: msg.input, output: msg.output, stream: msg.stream });
    waiter.notify();
  });
  helper.getNode("clearOut").on("input", msg => {
    received.clear.push({ output: msg.output, stream: msg.stream });
    waiter.notify();
  });
  helper.getNode("feedback").on("input", msg => {
    received.feedback.push({ path: msg.path, payload: { ...msg.payload } });
    const { page, ...rest } = msg.payload;
    received.byPath[msg.path] = rest;
    if (page !== undefined) received.pages.push({ path: msg.path, page });
    waiter.notify();
  });
  helper.getNode("statusOut").on("input", msg => {
    if (msg.status) {
      received.status.push({ ...msg.status });
      waiter.notify();
    }
  });

  function mark() {
    return {
      feedback: received.feedback.length,
      status: received.status.length,
      scene: received.scene.length,
      lscreen: received.lscreen.length,
      route: received.route.length,
      clear: received.clear.length,
      pages: received.pages.length,
    };
  }

  function waitForEmit(since, label, expected = {}) {
    const count = expected.count ?? 1;
    const minScene = expected.scene ?? 0;
    const minLscreen = expected.lscreen ?? 0;
    const minRoute = expected.route ?? 0;
    const minClear = expected.clear ?? 0;
    const minPages = expected.pages ?? 0;
    return waiter.waitFor(
      () =>
        received.feedback.length >= since.feedback + count * fbPerEmit &&
        received.status.length >= since.status + count &&
        received.scene.length >= since.scene + minScene &&
        received.lscreen.length >= since.lscreen + minLscreen &&
        received.route.length >= since.route + minRoute &&
        received.clear.length >= since.clear + minClear &&
        received.pages.length >= since.pages + minPages,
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

async function tap(path, holdMs = 10) {
  sendPanel(path, "Push");
  await wait(holdMs);
  sendPanel(path, "Release");
}

const quad = () => ({ "1": true, "2": true, "3": true, "4": true });

const wallState = active => ({
  online: true,
  endpoints: {
    inputs: { "1": "IN1-Media", "2": "IN2-Laptop", "3": "IN3OUT6-BluRay-Lounge" },
    outputs: { "1": "OUT1-TL", "2": "OUT2-TR", "3": "OUT3-BL", "4": "OUT4-BR", "5": "OUT5-Lobby" },
  },
  routes: { video: { out1: "in1", out2: "in1", out3: "in2", out4: "null" } },
  videowallOutputs: quad(),
  videowalls: {
    MainWall: {
      scenes: ["Combined", "Split", "Hybrid"],
      active,
      lscreens: { Combined_Full: "in1", Hybrid_TopTwo: "in3", Hybrid_Side: "RawAlias" },
      outputs: quad(),
      lscreenOutputs: {
        Combined_Full: quad(),
        Hybrid_TopTwo: { "1": true, "2": true },
        Hybrid_Side: {},
      },
    },
    LobbyWall: {
      scenes: ["Welcome"],
      active: { type: "scene", name: "Welcome" },
      lscreens: { Welcome_Main: "in2" },
      outputs: { "5": true },
      lscreenOutputs: { Welcome_Main: { "5": true } },
    },
  },
});

function slotList(received, kind, slots) {
  const list = [];
  for (let s = 1; s <= slots; s++) {
    const fb = received.byPath["NHD_VW_" + kind + s];
    if (fb.status !== 3) list.push([fb.text1, fb.text2, fb.status]);
  }
  return list;
}

describe("nhd-videowall-ui 4.0.0 component subflow", function () {
  this.timeout(10000);
  before(() => helper.startServer());
  after(() => helper.stopServer());
  afterEach(() => helper.unload());

  it("P4 shows each wall's active scene (or No active scene) and tap opens P6 directly", async () => {
    const { received, mark, waitForEmit } = await loadVideowall({}, wallState(undefined));
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial P4 wall list feedback");

    assert.deepEqual(received.byPath.NHD_VW_W1, { status: 2, text1: "LobbyWall", text2: "Welcome", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_W2, { status: 1, text1: "MainWall", text2: "No active scene", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_W3, { status: 3, text1: "", text2: "", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_W_PREV, { status: 2, text1: "", text2: "1/1", value: "" });
    assert.deepEqual(received.pages, [], "background refresh never sends page");

    // Tapping a wall opens P6 directly without sending scene active
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall selection and P6 flip", { pages: 1 });
    assert.deepEqual(received.pages, [{ path: "NHD_VW_W2", page: "P6" }]);
    assert.deepEqual(received.scene, []);
    assert.equal(received.byPath.NHD_VW_W1.status, 1);
    assert.equal(received.byPath.NHD_VW_W2.status, 2);
    assert.deepEqual(received.byPath.NHD_VW_SC1, { status: 1, text1: "Combined", text2: "hold to recall", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC2, { status: 1, text1: "Split", text2: "hold to recall", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC3, { status: 1, text1: "Hybrid", text2: "hold to recall", value: "" });
    assert.equal(received.byPath.NHD_VW_TG1.status, 3, "unknown active scene shows empty target list");
    assert.equal(received.status.at(-1).text, "MainWall | no scene | no input");

    // Release and empty slots do nothing; a later refresh sends no page
    before = mark();
    sendPanel("NHD_VW_W1", "Release");
    sendPanel("NHD_VW_W3", "Push");
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "nhd.videowalls refresh after ignored inputs");
    assert.equal(received.pages.length, 1);
    assert.equal(received.byPath.NHD_VW_W2.status, 2);
  });

  it("P5 tap opens P6 for active or inactive scene without recalling it, keeping P4 active scene intact", async () => {
    const { received, mark, waitForEmit } = await loadVideowall(
      { HOLD_MS: 120 },
      wallState({ type: "scene", name: "Split" })
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall selection", { pages: 1 });
    assert.deepEqual(received.byPath.NHD_VW_W2, { status: 2, text1: "MainWall", text2: "Split", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC1, { status: 1, text1: "Combined", text2: "hold to recall", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC2, { status: 2, text1: "Split", text2: "Active", value: "" });

    // Tap inactive Combined scene -> opens P6 showing Combined, sends no scene active, P4 still says Split
    before = mark();
    await tap("NHD_VW_SC1");
    await waitForEmit(before, "tap inactive Combined scene opens P6", { pages: 1 });
    assert.deepEqual(received.scene, []);
    assert.deepEqual(received.pages.at(-1), { path: "NHD_VW_SC1", page: "P6" });
    assert.deepEqual(slotList(received, "TG", 4), [["Full", "Media", 1]]);
    assert.equal(received.byPath.NHD_VW_W2.text2, "Split");
    assert.equal(received.byPath.NHD_VW_SC1.status, 1);
    assert.equal(received.byPath.NHD_VW_SC1.text2, "hold to recall");
    assert.equal(received.byPath.NHD_VW_SC2.status, 2);
    assert.equal(received.status.at(-1).text, "MainWall | Combined | no input");

    // External refresh with Split still active keeps P6 on the viewed inactive scene
    before = mark();
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "refresh keeps viewed inactive scene");
    assert.deepEqual(slotList(received, "TG", 4), [["Full", "Media", 1]]);

    // Tap active Split scene -> opens P6 for Split without recalling
    before = mark();
    await tap("NHD_VW_SC2");
    await waitForEmit(before, "tap active Split scene opens P6", { pages: 1 });
    assert.deepEqual(received.scene, []);
    assert.deepEqual(received.pages.at(-1), { path: "NHD_VW_SC2", page: "P6" });
    assert.deepEqual(slotList(received, "TG", 4), [
      ["TL", "Media", 1],
      ["TR", "Media", 1],
      ["BL", "Laptop", 1],
      ["BR", "Unrouted", 1],
    ]);
  });

  it("P5 hold recalls the scene in place without flipping pages, including re-recalling the active scene", async () => {
    const { received, config, mark, waitForEmit } = await loadVideowall(
      { HOLD_MS: 60 },
      wallState({ type: "scene", name: "Split" })
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall selection", { pages: 1 });

    // Hold inactive Combined scene -> recalls it, updates P4/P5/P6 optimistically, emits no page
    before = mark();
    sendPanel("NHD_VW_SC1", "Push");
    await waitForEmit(before, "hold Combined recalls scene", { scene: 1 });
    assert.deepEqual(received.scene, [{ wall: "MainWall", scene: "Combined" }]);
    assert.equal(received.pages.length, 1, "scene hold does not emit page");
    assert.equal(received.byPath.NHD_VW_W2.text2, "Combined");
    assert.deepEqual(received.byPath.NHD_VW_SC1, { status: 2, text1: "Combined", text2: "Active", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC2, { status: 1, text1: "Split", text2: "hold to recall", value: "" });
    assert.deepEqual(slotList(received, "TG", 4), [["Full", "Media", 1]]);

    // Release after hold must not emit a page flip
    sendPanel("NHD_VW_SC1", "Release");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.equal(received.pages.length, 1);

    // Hold the now-pending/active scene explicitly re-recalls it
    before = mark();
    sendPanel("NHD_VW_SC1", "Push");
    await waitForEmit(before, "hold active scene re-recalls", { scene: 1 });
    assert.equal(received.scene.length, 2);
    assert.deepEqual(received.scene.at(-1), { wall: "MainWall", scene: "Combined" });
    sendPanel("NHD_VW_SC1", "Release");
  });

  async function openWall(scene = "Split", settings = {}) {
    const state = wallState({ type: "scene", name: scene });
    const ui = await loadVideowall({ HOLD_MS: 100, ...settings }, state);
    async function draw(suffix) {
      const before = ui.mark();
      if (suffix) sendPanel("NHD_VW_" + suffix);
      else sendRefresh();
      await ui.waitForEmit(before, suffix || "refresh");
    }
    async function tapOutput(slot, port) {
      const before = ui.mark();
      await tap("NHD_VW_TG" + slot);
      await ui.waitForEmit(before, "tap TG" + slot, { [port]: 1 });
    }
    await draw();
    await draw("W2");
    return { ...ui, draw, tapOutput, state, cards: ui.received.byPath };
  }

  it("P6 starts unselected and ignores output taps until an input is selected", async () => {
    const { cards, received, draw } = await openWall("Hybrid");
    assert.equal(DEFAULTS.SRC_SLOTS, 4);
    assert.equal(DEFAULTS.TARGET_SLOTS, 6);
    await tap("NHD_VW_TG1");
    await tap("NHD_VW_TG3");
    await draw();
    assert.deepEqual(received.route, []);
    assert.deepEqual(received.lscreen, []);
    assert.deepEqual(slotList(received, "TG", 6), [
      ["Side", "RawAlias", 1], ["TopTwo", "BluRay", 1],
      ["BL", "Laptop", 1], ["BR", "Unrouted", 1],
    ]);
    assert.equal(cards.NHD_VW_SRC3.status, 1);
  });

  it("P6 selects on input Push, lights every match and routes several outputs without reselecting", async () => {
    const { received, cards, draw, tapOutput } = await openWall();
    await draw("SRC1");
    sendPanel("NHD_VW_SRC1", "Release");
    await draw();
    assert.deepEqual(received.route, []);
    assert.deepEqual(cards.NHD_VW_SRC1, { status: 2, text1: "Media", text2: "IN1", value: "" });
    assert.deepEqual(slotList(received, "TG", 4), [
      ["TL", "Media", 2], ["TR", "Media", 2], ["BL", "Laptop", 1], ["BR", "Unrouted", 1],
    ]);
    await tapOutput(3, "route");
    await tapOutput(4, "route");
    assert.deepEqual(received.route, [
      { input: 1, output: 3, stream: "all" }, { input: 1, output: 4, stream: "all" },
    ]);
    assert.deepEqual(cards.NHD_VW_TG4, { status: 2, text1: "BR", text2: "Media", value: "" });
    await draw("SRC2");
    assert.equal(cards.NHD_VW_SRC1.status, 1);
    assert.equal(cards.NHD_VW_SRC2.status, 2);
    assert.equal(cards.NHD_VW_TG4.status, 1);
    assert.equal(received.status.at(-1).text, "MainWall | Split | IN2");
  });

  it("P6 routes one input to a Logical screen and an uncovered display, and ignores Logical screen holds", async () => {
    const { received, config, cards, draw, tapOutput } = await openWall("Hybrid");
    await draw("SRC3");
    assert.equal(cards.NHD_VW_TG2.status, 2);
    sendPanel("NHD_VW_TG2");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_VW_TG2", "Release");
    await draw();
    assert.deepEqual(received.lscreen, []);
    assert.deepEqual(received.clear, []);
    await tapOutput(1, "lscreen");
    await tapOutput(3, "route");
    assert.deepEqual(received.lscreen, [{ wall: "MainWall", scene: "Hybrid", lscreen: "Side", input: 3 }]);
    assert.deepEqual(received.route, [{ input: 3, output: 3, stream: "all" }]);
    assert.deepEqual(slotList(received, "TG", 4), [
      ["Side", "BluRay", 2], ["TopTwo", "BluRay", 2], ["BL", "BluRay", 2], ["BR", "Unrouted", 1],
    ]);
  });

  it("P6 holds clear displays with or without selection, including a nonmatching source, once per press", async () => {
    const { received, cards, draw, mark, waitForEmit } = await openWall();
    for (const slot of [1, 3, 2]) {
      if (slot === 3) await draw("SRC1");
      const before = mark();
      sendPanel("NHD_VW_TG" + slot);
      await waitForEmit(before, "hold display", { clear: 1 });
      sendPanel("NHD_VW_TG" + slot, "Release");
      await draw();
      assert.equal(cards["NHD_VW_TG" + slot].text2, "Unrouted");
      assert.equal(cards["NHD_VW_TG" + slot].status, 1);
    }
    assert.deepEqual(received.clear, [1, 3, 2].map(output => ({ output, stream: "all" })));
    assert.deepEqual(received.route, []);
    assert.equal(cards.NHD_VW_SRC1.status, 2);
  });

  it("P6 cancels a held output when a second finger selects a different input", async () => {
    const { received, config, draw, tapOutput } = await openWall();
    await draw("SRC1");
    sendPanel("NHD_VW_TG1");
    await draw("SRC2");
    await tapOutput(2, "route");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_VW_TG1", "Release");
    await draw();
    assert.deepEqual(received.route, [{ input: 2, output: 2, stream: "all" }]);
    assert.deepEqual(received.clear, []);
  });

  it("P6 lets a second finger route another display while the first display is held", async () => {
    const { received, draw, tapOutput, mark, waitForEmit } = await openWall("Split", { HOLD_MS: 200 });
    await draw("SRC2");
    const before = mark();
    sendPanel("NHD_VW_TG1");
    await tapOutput(2, "route");
    await waitForEmit(before, "independent clear", { count: 2, clear: 1 });
    sendPanel("NHD_VW_TG1", "Release");
    await draw();
    assert.deepEqual(received.route, [{ input: 2, output: 2, stream: "all" }]);
    assert.deepEqual(received.clear, [{ output: 1, stream: "all" }]);
  });

  it("P6 rejects a changed Logical screen membership or selected alias during a tap", async () => {
    const { received, draw, globalCtx, state, tapOutput } = await openWall("Hybrid");
    await draw("SRC2");
    sendPanel("NHD_VW_TG2");
    await draw();
    state.videowalls.MainWall.lscreenOutputs.Hybrid_TopTwo[3] = true;
    globalCtx.set("nhd", state);
    sendPanel("NHD_VW_TG2", "Release");
    await draw();
    sendPanel("NHD_VW_TG2");
    await draw();
    state.endpoints.inputs[2] = "IN2-Guest";
    globalCtx.set("nhd", state);
    sendPanel("NHD_VW_TG2", "Release");
    await draw();
    assert.deepEqual(received.lscreen, []);
    await tapOutput(2, "lscreen");
    assert.deepEqual(received.lscreen, [{ wall: "MainWall", scene: "Hybrid", lscreen: "TopTwo", input: 2 }]);
  });

  it("P6 redraws silently reassigned input and output slots without selecting or routing them", async () => {
    const { received, globalCtx, cards, draw, state } = await openWall("Hybrid");
    delete state.endpoints.inputs[1];
    globalCtx.set("nhd", state);
    await draw("SRC1");
    assert.equal(cards.NHD_VW_SRC1.text2, "IN2");
    assert.equal(cards.NHD_VW_SRC1.status, 1);
    await draw("SRC1");
    state.videowalls.MainWall.lscreenOutputs.Hybrid_Side = { "3": true };
    globalCtx.set("nhd", state);
    await tap("NHD_VW_TG3");
    await draw();
    assert.equal(cards.NHD_VW_TG3.text1, "BR");
    assert.deepEqual(received.route, []);
    await tap("NHD_VW_TG3");
    await draw();
    assert.deepEqual(received.route, [{ input: 2, output: 4, stream: "all" }]);
  });

  it("P6 rejects a hold after the display silently switched sources", async () => {
    const { received, globalCtx, config, draw, state } = await openWall();
    await draw("SRC2");
    state.routes.video.out1 = "in2";
    globalCtx.set("nhd", state);
    sendPanel("NHD_VW_TG1");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_VW_TG1", "Release");
    await draw();
    assert.deepEqual(received.clear, []);
    assert.deepEqual(received.route, []);
    assert.equal(received.byPath.NHD_VW_TG1.text2, "Laptop");
  });

  it("P6 clears selection and holds on local exits, wall taps and scene taps", async () => {
    const { received, config, cards, draw } = await openWall();
    for (const exit of ["SCENES", "BACK_TG", "W2", "SC1"]) {
      await draw("SRC1");
      sendPanel("NHD_VW_TG1");
      if (exit === "SC1") {
        await tap("NHD_VW_SC1");
        await draw();
      } else await draw(exit);
      assert.equal(cards.NHD_VW_SRC1.status, 1, exit);
      await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
      sendPanel("NHD_VW_TG1", "Release");
    }
    await draw();
    assert.deepEqual(received.pages.map(p => p.path), ["NHD_VW_W2", "NHD_VW_W2", "NHD_VW_SC1"]);
    assert.deepEqual(received.clear, []);
    assert.deepEqual(received.route, []);
    assert.deepEqual(received.lscreen, []);
  });

  it("preserves raw unknown source aliases on displays and keeps pending clear until alias is gone", async () => {
    const state = wallState({ type: "scene", name: "Split" });
    state.routes.video.out1 = "MysteryTX";
    const { received, globalCtx, mark, waitForEmit } = await loadVideowall({ HOLD_MS: 60 }, state);
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall Split raw alias", { pages: 1 });
    assert.deepEqual(received.byPath.NHD_VW_TG1, { status: 1, text1: "TL", text2: "MysteryTX", value: "" });
    before = mark();
    sendPanel("NHD_VW_TG1", "Push");
    await waitForEmit(before, "clear unknown alias on TL", { clear: 1 });
    sendPanel("NHD_VW_TG1", "Release");
    assert.equal(received.byPath.NHD_VW_TG1.text2, "Unrouted");

    const unknownAgain = wallState({ type: "scene", name: "Split" });
    unknownAgain.routes.video.out1 = "MysteryTX";
    globalCtx.set("nhd", unknownAgain);
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "refresh with raw alias does not confirm clear");
    assert.equal(received.byPath.NHD_VW_TG1.text2, "Unrouted");

    // Now device truly reports null -> clear confirmed
    const cleared = wallState({ type: "scene", name: "Split" });
    cleared.routes.video.out1 = "null";
    globalCtx.set("nhd", cleared);
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "refresh with null confirms clear");
    assert.equal(received.byPath.NHD_VW_TG1.text2, "Unrouted");
  });

  it("reverts optimistic scene, Logical Screen and display feedback on timeout and clears on confirm", async () => {
    const state = wallState({ type: "scene", name: "Split" });
    const { received, globalCtx, config, mark, waitForEmit } = await loadVideowall(
      { HOLD_MS: 60, EXPECT_TIMEOUT_MS: 120 },
      state
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    sendPanel("NHD_VW_SRC2", "Push");
    await waitForEmit(before, "MainWall IN2 selected", { count: 2, pages: 1 });

    // Display route reverts without confirmation
    before = mark();
    await tap("NHD_VW_TG4");
    await waitForEmit(before, "optimistic display route", { route: 1 });
    assert.equal(received.byPath.NHD_VW_TG4.text2, "Laptop");
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "unrelated refresh keeps pending");
    assert.equal(received.byPath.NHD_VW_TG4.text2, "Laptop");
    before = mark();
    await waitForEmit(before, "display route timeout reversion");
    assert.equal(received.byPath.NHD_VW_TG4.text2, "Unrouted");

    // Confirmed route clears its timer
    before = mark();
    await tap("NHD_VW_TG4");
    await waitForEmit(before, "second display route", { route: 1 });
    globalCtx.set("nhd", { ...state, routes: { video: { ...state.routes.video, out4: "in2" } } });
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "route confirmation refresh");
    const countAfterConfirm = received.feedback.length;
    await wait(config.EXPECT_TIMEOUT_MS + NO_SEND_MARGIN_MS);
    assert.equal(received.feedback.length, countAfterConfirm);

    // Scene recall reverts to device Split scene on timeout
    before = mark();
    sendPanel("NHD_VW_SC1", "Push");
    await waitForEmit(before, "hold Combined recall", { scene: 1 });
    assert.equal(received.byPath.NHD_VW_W2.text2, "Combined");
    assert.equal(received.byPath.NHD_VW_SC1.status, 2);
    assert.deepEqual(slotList(received, "TG", 4), [["Full", "Media", 1]]);
    sendPanel("NHD_VW_SC1", "Release");

    // Route Logical Screen Full optimistically, then both revert on timeout
    before = mark();
    sendPanel("NHD_VW_SRC2");
    await tap("NHD_VW_TG1");
    await waitForEmit(before, "optimistic lscreen route", { count: 2, lscreen: 1 });
    assert.deepEqual(slotList(received, "TG", 4), [["Full", "Laptop", 2]]);
    before = mark();
    await waitForEmit(before, "scene and lscreen timeout reversion", { count: 2 });
    assert.equal(received.byPath.NHD_VW_W2.text2, "Split");
    assert.equal(received.byPath.NHD_VW_SC1.status, 1);
    assert.equal(received.byPath.NHD_VW_SC2.status, 2);
    assert.equal(received.byPath.NHD_VW_TG1.text1, "TL");
    assert.equal(received.pages.length, 1, "timeouts never send page");
  });

  it("pages walls, scenes, targets, and sources, keeps the input across pages, suppresses hidden selections and cancels holds", async () => {
    const outputs = {};
    const wallOutputs = {};
    for (let i = 1; i <= 8; i++) {
      outputs[String(i)] = "OUT" + i + "-D" + i;
      wallOutputs[String(i)] = true;
    }
    const inputs = {};
    for (let i = 1; i <= 5; i++) inputs[String(i)] = "IN" + i + "-S" + i;
    const videowalls = {};
    for (const name of ["A", "B", "C"]) videowalls[name] = { scenes: [], lscreens: {}, outputs: {} };
    videowalls.A = {
      scenes: ["S1", "S2", "S3"],
      active: { type: "scene", name: "S1" },
      lscreens: { S1_Left: "in1" },
      outputs: wallOutputs,
      lscreenOutputs: { S1_Left: { "1": true } },
    };
    const { received, config, mark, waitForEmit } = await loadVideowall(
      { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 3, SRC_SLOTS: 2, HOLD_MS: 60 },
      { online: true, endpoints: { inputs, outputs }, routes: { video: { out2: "in1" } }, videowalls }
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial paged feedback");

    assert.deepEqual(received.byPath.NHD_VW_W_NEXT, { status: 1, text1: "", text2: "1/2", value: "" });
    before = mark();
    sendPanel("NHD_VW_W_NEXT", "Push");
    await waitForEmit(before, "wall next page");
    assert.equal(received.byPath.NHD_VW_W1.text1, "C");
    assert.equal(received.byPath.NHD_VW_W2.status, 3);
    assert.deepEqual(received.byPath.NHD_VW_W_PREV, { status: 1, text1: "", text2: "2/2", value: "" });
    assert.equal(received.byPath.NHD_VW_W_NEXT.status, 2);

    // Scene paging cancels an active scene hold
    sendPanel("NHD_VW_SC1", "Push");
    await wait(10);
    before = mark();
    sendPanel("NHD_VW_SC_NEXT", "Push");
    await waitForEmit(before, "scene next page cancels hold");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.scene, []);
    assert.equal(received.byPath.NHD_VW_SC1.text1, "S3");
    assert.equal(received.byPath.NHD_VW_SC_NEXT.status, 2);
    sendPanel("NHD_VW_SC1", "Release");

    before = mark();
    sendPanel("NHD_VW_SRC1");
    await waitForEmit(before, "select S1");
    sendPanel("NHD_VW_TG2");
    before = mark();
    sendPanel("NHD_VW_SRC_NEXT");
    await waitForEmit(before, "page away from S1");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_VW_TG2", "Release");
    await tap("NHD_VW_TG2");
    before = mark();
    sendRefresh();
    await waitForEmit(before, "hidden input cannot route");
    assert.equal(received.byPath.NHD_VW_SRC1.text2, "IN3");
    assert.equal(received.byPath.NHD_VW_TG2.status, 1);
    assert.deepEqual(received.route, []);

    before = mark();
    sendPanel("NHD_VW_SRC_PREV");
    await waitForEmit(before, "return to S1");
    assert.equal(received.byPath.NHD_VW_TG2.status, 2);
    sendPanel("NHD_VW_TG2");
    before = mark();
    sendPanel("NHD_VW_TG_NEXT");
    await waitForEmit(before, "output page cancels hold");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_VW_TG2", "Release");
    assert.equal(received.byPath.NHD_VW_TG1.text1, "D4");
    assert.equal(received.byPath.NHD_VW_SRC1.status, 2);
    before = mark();
    await tap("NHD_VW_TG1");
    await waitForEmit(before, "route on second page", { route: 1 });
    assert.deepEqual(received.route, [{ input: 1, output: 4, stream: "all" }]);
    assert.deepEqual(received.clear, []);
    assert.equal(received.pages.length, 0);
  });

  it("handles offline state, custom prefixes/pages, and clears timers on unload", async () => {
    const state = wallState({ type: "scene", name: "Split" });
    state.online = false;
    const { received, config, mark, waitForEmit } = await loadVideowall(
      { PREFIX: "nhd2", PATH_PREFIX: "VW2", ROUTE_PAGE: "Route", HOLD_MS: 60 },
      state,
      "nhd2"
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial offline feedback");
    assert.deepEqual(received.byPath.VW2_W1, { status: 1, text1: "LobbyWall", text2: "Offline", value: "" });
    assert.deepEqual(received.byPath.VW2_SC1, { status: 1, text1: "Welcome", text2: "Offline", value: "" });
    assert.equal(received.status.at(-1).fill, "red");

    before = mark();
    sendPanel("VW2_W2", "Push");
    await waitForEmit(before, "custom prefix wall selection and Route flip", { pages: 1 });
    assert.deepEqual(received.pages, [{ path: "VW2_W2", page: "Route" }]);
    assert.deepEqual(received.byPath.VW2_SC2, { status: 1, text1: "Split", text2: "Offline", value: "" });
    assert.deepEqual(received.byPath.VW2_TG1, { status: 1, text1: "TL", text2: "Offline", value: "" });
    assert.deepEqual(received.byPath.VW2_SRC1, { status: 1, text1: "Media", text2: "Offline", value: "" });

    // Unload clears active hold timers
    sendPanel("VW2_SC1", "Push");
    sendPanel("VW2_TG1", "Push");
    await helper.unload();
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.scene, []);
    assert.deepEqual(received.clear, []);
  });

  it("cancels active scene hold when scene is removed or wall changes", async () => {
    const { received, globalCtx, config, mark, waitForEmit } = await loadVideowall(
      { HOLD_MS: 120 },
      wallState({ type: "scene", name: "Split" })
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall selection", { pages: 1 });

    // Remove Combined scene while holding SC1 -> no recall, no page flip on release
    before = mark();
    sendPanel("NHD_VW_SC1", "Push");
    sendRefresh("sync");
    await waitForEmit(before, "SC1 hold Push barrier");
    const shrunk = wallState({ type: "scene", name: "Split" });
    shrunk.videowalls.MainWall.scenes = ["Split"];
    globalCtx.set("nhd", shrunk);
    before = mark();
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "scene list shrunk");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_VW_SC1", "Release");
    await wait(40);
    assert.deepEqual(received.scene, [], "removed scene must not recall");
    assert.equal(received.pages.length, 1, "removed scene must not flip to P6");

    // Wall switch cancels active scene hold
    globalCtx.set("nhd", wallState({ type: "scene", name: "Split" }));
    before = mark();
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "restore MainWall scenes");
    before = mark();
    sendPanel("NHD_VW_SC1", "Push");
    sendRefresh("sync");
    await waitForEmit(before, "second SC1 hold barrier");
    before = mark();
    sendPanel("NHD_VW_W1", "Push");
    await waitForEmit(before, "switch to LobbyWall cancels scene hold", { pages: 1 });
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.scene, [], "wall switch must cancel scene hold");

    // Tapping SC2 while SC1 is held cancels SC1's scene hold so SC1 does not recall behind P6
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "return to MainWall", { pages: 1 });
    before = mark();
    sendPanel("NHD_VW_SC1", "Push");
    sendRefresh("sync");
    await waitForEmit(before, "overlapping SC1 hold barrier");
    before = mark();
    await tap("NHD_VW_SC2");
    await waitForEmit(before, "tap SC2 cancels SC1 hold and opens P6", { pages: 1 });
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.scene, [], "tapping SC2 must cancel overlapping SC1 hold");
    sendPanel("NHD_VW_SC1", "Release");
  });

  it("cancels active output hold on external or silent scene change so no stale clear or route fires", async () => {
    const { received, globalCtx, config, mark, waitForEmit } = await loadVideowall(
      { HOLD_MS: 180 },
      wallState({ type: "scene", name: "Split" })
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall Split target list", { pages: 1 });

    // External scene change with refresh cancels active hold timer and prevents stale Release route
    before = mark();
    sendPanel("NHD_VW_TG1", "Push");
    sendRefresh("sync");
    await waitForEmit(before, "TG1 lit hold Push barrier");

    globalCtx.set("nhd", wallState({ type: "scene", name: "Combined" }));
    before = mark();
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "Combined scene refresh feedback");
    assert.equal(received.byPath.NHD_VW_TG1.text1, "Full");

    sendPanel("NHD_VW_TG1", "Release");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, [], "stale hold timer must not clear out1");
    assert.deepEqual(received.route, [], "stale Release must not route out1");
    assert.deepEqual(received.lscreen, [], "stale Release must not route Full");

    // Silent scene change (no refresh) before HOLD_MS expiry
    globalCtx.set("nhd", wallState({ type: "scene", name: "Split" }));
    before = mark();
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "restore Split scene");
    before = mark();
    sendPanel("NHD_VW_TG1", "Push");
    sendRefresh("sync");
    await waitForEmit(before, "second TG1 hold barrier");
    globalCtx.set("nhd", wallState({ type: "scene", name: "Combined" }));
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, [], "silent scene change must cancel hold timer");
    sendPanel("NHD_VW_TG1", "Release");
    await wait(40);
    assert.deepEqual(received.lscreen, [], "Release after silent scene change must not route");

    // Route changes to IN2 while holding an optimistic pending IN1 -> must not clear IN2
    const pendingState = wallState({ type: "scene", name: "Split" });
    pendingState.routes.video.out1 = "null";
    globalCtx.set("nhd", pendingState);
    before = mark();
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "reset Split with out1 null");
    before = mark();
    sendPanel("NHD_VW_SRC1");
    await tap("NHD_VW_TG1");
    await waitForEmit(before, "optimistic pending IN1 on out1", { count: 2, route: 1 });
    before = mark();
    sendPanel("NHD_VW_TG1", "Push");
    sendRefresh("sync");
    await waitForEmit(before, "hold optimistic IN1 barrier");
    const switchedState = wallState({ type: "scene", name: "Split" });
    switchedState.routes.video.out1 = "in2";
    globalCtx.set("nhd", switchedState);
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "device switched out1 to in2");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, [], "hold expiry must check latest device route, not pending IN1");
    sendPanel("NHD_VW_TG1", "Release");
    await wait(40);
    assert.equal(received.route.length, 1, "Release after suppressed hold must not re-route");
  });

  it("shows empty grids when there are no walls and supports single-wall videowallOutputs fallback", async () => {
    const { received, globalCtx, mark, waitForEmit } = await loadVideowall(
      {},
      { online: true, endpoints: { inputs: {}, outputs: {} }, videowalls: {} }
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "empty grid feedback");
    assert.deepEqual(received.byPath.NHD_VW_W1, { status: 3, text1: "", text2: "", value: "" });
    assert.equal(received.byPath.NHD_VW_SC1.status, 3);
    assert.equal(received.byPath.NHD_VW_TG1.status, 3);
    assert.equal(received.byPath.NHD_VW_SRC1.status, 3);
    assert.equal(received.status.at(-1).text, "no wall | no scene | no input");

    globalCtx.set("nhd", {
      online: true,
      endpoints: { inputs: { "1": "IN1-A" }, outputs: { "1": "OUT1-A", "2": "OUT2-B" } },
      routes: { video: {} },
      videowallOutputs: { "1": true, "2": true },
      videowalls: { Only: { scenes: ["S1"], active: { type: "scene", name: "S1" }, lscreens: {}, outputs: {} } },
    });
    before = mark();
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "single-wall fallback outputs");
    assert.deepEqual(slotList(received, "TG", 4), [
      ["A", "Unrouted", 1],
      ["B", "Unrouted", 1],
    ]);
  });
});
