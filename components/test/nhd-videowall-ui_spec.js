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

describe("nhd-videowall-ui 3.0.0 component subflow", function () {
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
    assert.equal(received.status.at(-1).text, "MainWall | no scene | no target");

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
    assert.deepEqual(slotList(received, "TG", 4), [["Full", "Media", 2]]);
    assert.equal(received.byPath.NHD_VW_W2.text2, "Split");
    assert.equal(received.byPath.NHD_VW_SC1.status, 1);
    assert.equal(received.byPath.NHD_VW_SC1.text2, "hold to recall");
    assert.equal(received.byPath.NHD_VW_SC2.status, 2);
    assert.equal(received.status.at(-1).text, "MainWall | Combined | Full");

    // External refresh with Split still active keeps P6 on the viewed inactive scene
    before = mark();
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "refresh keeps viewed inactive scene");
    assert.deepEqual(slotList(received, "TG", 4), [["Full", "Media", 2]]);

    // Tap active Split scene -> opens P6 for Split without recalling
    before = mark();
    await tap("NHD_VW_SC2");
    await waitForEmit(before, "tap active Split scene opens P6", { pages: 1 });
    assert.deepEqual(received.scene, []);
    assert.deepEqual(received.pages.at(-1), { path: "NHD_VW_SC2", page: "P6" });
    assert.deepEqual(slotList(received, "TG", 4), [
      ["TL", "Media", 2],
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
    assert.deepEqual(slotList(received, "TG", 4), [["Full", "Media", 2]]);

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

  it("P6 Combined scene puts Logical Screen on the left, routes on source tap, and ignores source holds", async () => {
    const { received, config, mark, waitForEmit } = await loadVideowall(
      { HOLD_MS: 60 },
      wallState({ type: "scene", name: "Combined" })
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall Combined target list", { pages: 1 });
    assert.deepEqual(slotList(received, "TG", 4), [["Full", "Media", 2]]);
    // Lit source on a Logical Screen shows IN1 (never hold: clear)
    assert.deepEqual(received.byPath.NHD_VW_SRC1, { status: 2, text1: "Media", text2: "IN1", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SRC2, { status: 1, text1: "Laptop", text2: "IN2", value: "" });

    // Hold lit source on Logical Screen -> does nothing (no clear, no route)
    sendPanel("NHD_VW_SRC1", "Push");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_VW_SRC1", "Release");
    await wait(40);
    assert.deepEqual(received.clear, []);
    assert.deepEqual(received.lscreen, []);
    assert.deepEqual(received.route, []);

    // Tap source IN2 -> routes Logical Screen Full via Output 2
    before = mark();
    await tap("NHD_VW_SRC2");
    await waitForEmit(before, "Combined Logical Screen route output", { lscreen: 1 });
    assert.deepEqual(received.lscreen, [{ wall: "MainWall", scene: "Combined", lscreen: "Full", input: 2 }]);
    assert.deepEqual(received.route, []);
    assert.deepEqual(received.clear, []);
    assert.deepEqual(slotList(received, "TG", 4), [["Full", "Laptop", 2]]);
    assert.deepEqual(received.byPath.NHD_VW_SRC1, { status: 1, text1: "Media", text2: "IN1", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SRC2, { status: 2, text1: "Laptop", text2: "IN2", value: "" });
  });

  it("P6 refuses a source tap when the selected display was silently covered by a Logical Screen", async () => {
    const { received, globalCtx, config, mark, waitForEmit } = await loadVideowall(
      {},
      wallState({ type: "scene", name: "Hybrid" })
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall Hybrid target list", { pages: 1 });
    before = mark();
    sendPanel("NHD_VW_TG3", "Push");
    await waitForEmit(before, "select BL (OUT3)");
    assert.equal(received.byPath.NHD_VW_TG3.status, 2);

    // OUT3 joins a Logical Screen with no refresh message, so the panel still shows BL selected
    const covered = wallState({ type: "scene", name: "Hybrid" });
    covered.videowalls.MainWall.lscreenOutputs.Hybrid_Side = { "3": true };
    globalCtx.set("nhd", covered);
    before = mark();
    await tap("NHD_VW_SRC2");
    await waitForEmit(before, "feedback shows the new selection");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.route, [], "must not route a target the user did not see selected");
    assert.deepEqual(received.lscreen, [], "must not send a Logical Screen the user did not see selected");
  });

  it("P6 holding a source shown unlit clears nothing, even if the device switched to it without a refresh", async () => {
    const { received, globalCtx, config, mark, waitForEmit } = await loadVideowall(
      { HOLD_MS: 60 },
      wallState({ type: "scene", name: "Split" })
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall Split target list", { pages: 1 });
    assert.equal(received.byPath.NHD_VW_SRC2.status, 1, "IN2 shown unlit on TL");

    const switched = wallState({ type: "scene", name: "Split" });
    switched.routes.video.out1 = "in2";
    globalCtx.set("nhd", switched);
    sendPanel("NHD_VW_SRC2", "Push");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_VW_SRC2", "Release");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, [], "a hold on a source the panel showed unlit must not clear");
  });

  it("P6 tapping another source while the lit source is held routes it and cancels the hold", async () => {
    const { received, config, mark, waitForEmit } = await loadVideowall(
      { HOLD_MS: 200 },
      wallState({ type: "scene", name: "Split" })
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall Split target list", { pages: 1 });
    assert.equal(received.byPath.NHD_VW_SRC1.text2, "hold: clear");

    // Hold lit IN1 on TL, and before the hold completes tap IN2 with another finger
    sendPanel("NHD_VW_SRC1", "Push");
    await wait(60);
    before = mark();
    await tap("NHD_VW_SRC2");
    await waitForEmit(before, "route IN2 to TL", { route: 1 });
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_VW_SRC1", "Release");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.route, [{ input: 2, output: 1, stream: "all" }]);
    assert.deepEqual(received.clear, [], "the held source must not clear the route the tap just sent");
  });

  it("P6 Split scene routes selected display on source tap, clears on lit source hold, ignores unlit source hold", async () => {
    const { received, globalCtx, config, mark, waitForEmit } = await loadVideowall(
      { HOLD_MS: 60 },
      wallState({ type: "scene", name: "Split" })
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall Split target list", { pages: 1 });
    assert.deepEqual(slotList(received, "TG", 4), [
      ["TL", "Media", 2],
      ["TR", "Media", 1],
      ["BL", "Laptop", 1],
      ["BR", "Unrouted", 1],
    ]);
    assert.deepEqual(received.byPath.NHD_VW_SRC1, { status: 2, text1: "Media", text2: "hold: clear", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SRC2, { status: 1, text1: "Laptop", text2: "IN2", value: "" });

    // Hold unlit source IN2 on TL -> does nothing (no clear, no route)
    sendPanel("NHD_VW_SRC2", "Push");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_VW_SRC2", "Release");
    await wait(40);
    assert.deepEqual(received.clear, []);
    assert.deepEqual(received.route, []);

    // Select BR (unrouted) and tap IN3 -> routes output 4
    before = mark();
    sendPanel("NHD_VW_TG4", "Push");
    await waitForEmit(before, "select BR target");
    assert.equal(received.byPath.NHD_VW_SRC1.status, 1);
    assert.equal(received.byPath.NHD_VW_SRC2.status, 1);
    before = mark();
    await tap("NHD_VW_SRC3");
    await waitForEmit(before, "route IN3 to BR", { route: 1 });
    assert.deepEqual(received.route, [{ input: 3, output: 4, stream: "all" }]);
    assert.deepEqual(received.byPath.NHD_VW_TG4, { status: 2, text1: "BR", text2: "BluRay", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SRC3, { status: 2, text1: "BluRay", text2: "hold: clear", value: "" });

    // Confirm IN3 on the device before holding to clear
    const brRouted = wallState({ type: "scene", name: "Split" });
    brRouted.routes.video.out4 = "in3";
    globalCtx.set("nhd", brRouted);
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "confirm IN3 on BR");

    // Hold lit IN3 -> clears output 4; Release after hold does not re-route
    before = mark();
    sendPanel("NHD_VW_SRC3", "Push");
    await waitForEmit(before, "hold lit IN3 clears BR", { clear: 1 });
    assert.deepEqual(received.clear, [{ output: 4, stream: "all" }]);
    assert.deepEqual(received.byPath.NHD_VW_TG4, { status: 2, text1: "BR", text2: "Unrouted", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SRC3, { status: 1, text1: "BluRay", text2: "IN3", value: "" });
    sendPanel("NHD_VW_SRC3", "Release");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.equal(received.route.length, 1, "release after clear hold must not route");
  });

  it("P6 Hybrid scene mixes Logical Screens and uncovered wall displays and switches source hold: clear text", async () => {
    const { received, mark, waitForEmit } = await loadVideowall({}, wallState({ type: "scene", name: "Hybrid" }));
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall Hybrid target list", { pages: 1 });
    assert.deepEqual(slotList(received, "TG", 4), [
      ["Side", "RawAlias", 2],
      ["TopTwo", "BluRay", 1],
      ["BL", "Laptop", 1],
      ["BR", "Unrouted", 1],
    ]);

    // Select TopTwo (Logical Screen showing IN3) -> SRC3 lit without hold: clear
    before = mark();
    sendPanel("NHD_VW_TG2", "Push");
    await waitForEmit(before, "select TopTwo Logical Screen");
    assert.deepEqual(received.byPath.NHD_VW_SRC3, { status: 2, text1: "BluRay", text2: "IN3", value: "" });

    // Route IN2 to TopTwo (Output 2)
    before = mark();
    await tap("NHD_VW_SRC2");
    await waitForEmit(before, "route IN2 to TopTwo", { lscreen: 1 });
    assert.deepEqual(received.lscreen, [{ wall: "MainWall", scene: "Hybrid", lscreen: "TopTwo", input: 2 }]);

    // Select BL (uncovered display showing IN2) -> SRC2 lit with hold: clear
    before = mark();
    sendPanel("NHD_VW_TG3", "Push");
    await waitForEmit(before, "select BL display");
    assert.deepEqual(received.byPath.NHD_VW_SRC2, { status: 2, text1: "Laptop", text2: "hold: clear", value: "" });

    // Route IN1 to BL (Output 3)
    before = mark();
    await tap("NHD_VW_SRC1");
    await waitForEmit(before, "route IN1 to BL", { route: 1 });
    assert.deepEqual(received.route, [{ input: 1, output: 3, stream: "all" }]);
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
    assert.deepEqual(received.byPath.NHD_VW_TG1, { status: 2, text1: "TL", text2: "MysteryTX", value: "" });
    assert.equal(received.byPath.NHD_VW_SRC1.status, 1, "unknown alias lights no source");

    // Route IN1, confirm it on the device, clear it, then verify MysteryTX does not confirm the clear
    before = mark();
    await tap("NHD_VW_SRC1");
    await waitForEmit(before, "route IN1 over raw alias", { route: 1 });
    const routed = wallState({ type: "scene", name: "Split" });
    routed.routes.video.out1 = "in1";
    globalCtx.set("nhd", routed);
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "confirm IN1 on TL");
    before = mark();
    sendPanel("NHD_VW_SRC1", "Push");
    await waitForEmit(before, "clear IN1 on TL", { clear: 1 });
    sendPanel("NHD_VW_SRC1", "Release");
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
    sendPanel("NHD_VW_TG4", "Push");
    await waitForEmit(before, "MainWall BR selected", { count: 2, pages: 1 });

    // Display route reverts without confirmation
    before = mark();
    await tap("NHD_VW_SRC2");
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
    await tap("NHD_VW_SRC2");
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
    assert.deepEqual(slotList(received, "TG", 4), [["Full", "Media", 2]]);
    sendPanel("NHD_VW_SC1", "Release");

    // Route Logical Screen Full optimistically, then both revert on timeout
    before = mark();
    await tap("NHD_VW_SRC2");
    await waitForEmit(before, "optimistic lscreen route", { lscreen: 1 });
    assert.deepEqual(slotList(received, "TG", 4), [["Full", "Laptop", 2]]);
    before = mark();
    await waitForEmit(before, "scene and lscreen timeout reversion", { count: 2 });
    assert.equal(received.byPath.NHD_VW_W2.text2, "Split");
    assert.equal(received.byPath.NHD_VW_SC1.status, 1);
    assert.equal(received.byPath.NHD_VW_SC2.status, 2);
    assert.equal(received.byPath.NHD_VW_TG1.text1, "TL");
    assert.equal(received.pages.length, 1, "timeouts never send page");
  });

  it("pages walls, scenes, targets, and sources, keeps target across target pages, and clears holds on _SCENES or page change", async () => {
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

    // Source paging cancels an active source hold
    before = mark();
    sendPanel("NHD_VW_TG2", "Push");
    await waitForEmit(before, "select D2 showing IN1");
    sendPanel("NHD_VW_SRC1", "Push");
    await wait(10);
    before = mark();
    sendPanel("NHD_VW_SRC_NEXT", "Push");
    await waitForEmit(before, "source next page cancels hold");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, []);
    assert.equal(received.byPath.NHD_VW_SRC1.text2, "IN3");
    sendPanel("NHD_VW_SRC1", "Release");

    // Target paging keeps selectedTarget (D2) across pages and cancels holds
    before = mark();
    sendPanel("NHD_VW_SRC_PREV", "Push");
    await waitForEmit(before, "source prev page");
    sendPanel("NHD_VW_SRC1", "Push");
    await wait(10);
    before = mark();
    sendPanel("NHD_VW_TG_NEXT", "Push");
    await waitForEmit(before, "target next page cancels hold");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, []);
    assert.equal(received.byPath.NHD_VW_TG1.text1, "D4");
    assert.equal(received.status.at(-1).text, "A | S1 | D2", "target paging preserves selectedTarget");
    assert.equal(received.byPath.NHD_VW_SRC1.status, 1, "a selected target paged off P6 lights no source");
    assert.equal(received.byPath.NHD_VW_SRC1.text2, "IN1", "no hold: clear hint for a target off screen");

    // _SCENES top bar button clears holds without emitting page
    sendPanel("NHD_VW_SRC1", "Push");
    await wait(10);
    before = mark();
    sendPanel("NHD_VW_SCENES", "Push");
    await waitForEmit(before, "_SCENES clears holds without page");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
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
    sendPanel("VW2_SRC1", "Push");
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

  it("cancels active source hold on external or silent scene change so no stale clear or route fires", async () => {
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
    sendPanel("NHD_VW_SRC1", "Push");
    sendRefresh("sync");
    await waitForEmit(before, "SRC1 lit hold Push barrier");

    globalCtx.set("nhd", wallState({ type: "scene", name: "Combined" }));
    before = mark();
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "Combined scene refresh feedback");
    assert.equal(received.byPath.NHD_VW_TG1.text1, "Full");

    sendPanel("NHD_VW_SRC1", "Release");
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
    sendPanel("NHD_VW_SRC1", "Push");
    sendRefresh("sync");
    await waitForEmit(before, "second SRC1 hold barrier");
    globalCtx.set("nhd", wallState({ type: "scene", name: "Combined" }));
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, [], "silent scene change must cancel hold timer");
    sendPanel("NHD_VW_SRC1", "Release");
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
    await tap("NHD_VW_SRC1");
    await waitForEmit(before, "optimistic pending IN1 on out1", { route: 1 });
    before = mark();
    sendPanel("NHD_VW_SRC1", "Push");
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
    sendPanel("NHD_VW_SRC1", "Release");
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
    assert.equal(received.status.at(-1).text, "no wall | no scene | no target");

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
      ["A", "Unrouted", 2],
      ["B", "Unrouted", 1],
    ]);
  });
});
