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

const NUM_ENV = ["WALL_SLOTS", "SCENE_SLOTS", "IN_SLOTS", "TARGET_SLOTS", "CLEAR_HOLD_MS", "EXPECT_TIMEOUT_MS"];

function envList(values) {
  return Object.entries(values).map(([name, value]) => ({
    name,
    type: NUM_ENV.includes(name) ? "num" : "str",
    value: String(value),
  }));
}

async function loadVideowall(settings = {}, nhdState = null, prefix = "nhd") {
  const config = { ...DEFAULTS, ...settings };
  const fbPerEmit = config.WALL_SLOTS + config.SCENE_SLOTS + config.IN_SLOTS + config.TARGET_SLOTS + 8;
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

function targets(received, slots = 6) {
  const list = [];
  for (let s = 1; s <= slots; s++) {
    const fb = received.byPath["NHD_VW_TG" + s];
    if (fb.status !== 3) list.push([fb.text1, fb.text2, fb.status]);
  }
  return list;
}

describe("nhd-videowall-ui component subflow", function () {
  this.timeout(10000);
  before(() => helper.startServer());
  after(() => helper.stopServer());
  afterEach(() => helper.unload());

  it("P4 lists walls with scene counts and a wall tap selects it and flips to P5", async () => {
    const { received, mark, waitForEmit } = await loadVideowall({}, wallState({ type: "scene", name: "Split" }));
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial P4 wall list feedback");

    assert.deepEqual(received.byPath.NHD_VW_W1, { status: 2, text1: "LobbyWall", text2: "1 scene", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_W2, { status: 1, text1: "MainWall", text2: "3 scenes", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_W3, { status: 3, text1: "", text2: "", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_W_PREV, { status: 2, text1: "", text2: "1/1", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC1, { status: 2, text1: "Welcome", text2: "LobbyWall", value: "" });
    assert.deepEqual(received.pages, [], "background refresh never sends page");

    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall selection and P5 flip", { pages: 1 });
    assert.deepEqual(received.pages, [{ path: "NHD_VW_W2", page: "P5" }]);
    assert.equal(received.byPath.NHD_VW_W1.status, 1);
    assert.equal(received.byPath.NHD_VW_W2.status, 2);
    assert.deepEqual(received.byPath.NHD_VW_SC1, { status: 1, text1: "Combined", text2: "MainWall", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC2, { status: 2, text1: "Split", text2: "MainWall", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC3, { status: 1, text1: "Hybrid", text2: "MainWall", value: "" });
    assert.equal(received.byPath.NHD_VW_SC4.status, 3);
    assert.deepEqual(received.scene, []);

    // Release and empty slots do nothing; a later refresh sends no page
    before = mark();
    sendPanel("NHD_VW_W1", "Release");
    sendPanel("NHD_VW_W3", "Push");
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "nhd.videowalls refresh after ignored inputs");
    assert.equal(received.pages.length, 1);
    assert.equal(received.byPath.NHD_VW_W2.status, 2);
  });

  it("P5 scene tap recalls the scene, shows it active at once and flips to P6", async () => {
    const { received, mark, waitForEmit } = await loadVideowall({}, wallState({ type: "scene", name: "Split" }));
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall selection feedback", { pages: 1 });

    before = mark();
    sendPanel("NHD_VW_SC1", "Push");
    await waitForEmit(before, "Combined scene recall and P6 flip", { scene: 1, pages: 1 });
    assert.deepEqual(received.scene, [{ wall: "MainWall", scene: "Combined" }]);
    assert.deepEqual(received.pages.at(-1), { path: "NHD_VW_SC1", page: "P6" });
    assert.equal(received.byPath.NHD_VW_SC1.status, 2);
    assert.equal(received.byPath.NHD_VW_SC2.status, 1);
    assert.deepEqual(targets(received), [["Full", "Media", 2]]);
    assert.equal(received.status.at(-1).text, "MainWall | Combined | IN1");
  });

  it("P5 tap on the already-active scene flips to P6 without resending scene active", async () => {
    const { received, mark, waitForEmit } = await loadVideowall({}, wallState({ type: "scene", name: "Split" }));
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall selection feedback", { pages: 1 });

    // Active scene: navigate only, so live Split-mode routes are not reset
    before = mark();
    sendPanel("NHD_VW_SC2", "Push");
    await waitForEmit(before, "already-active Split scene P6 flip", { pages: 1 });
    assert.deepEqual(received.scene, []);
    assert.deepEqual(received.pages.at(-1), { path: "NHD_VW_SC2", page: "P6" });
    assert.equal(received.byPath.NHD_VW_SC2.status, 2);
    assert.equal(targets(received).length, 4);

    // A different scene still recalls and flips
    before = mark();
    sendPanel("NHD_VW_SC1", "Push");
    await waitForEmit(before, "Combined scene recall and P6 flip", { scene: 1, pages: 1 });
    assert.deepEqual(received.scene, [{ wall: "MainWall", scene: "Combined" }]);
    assert.deepEqual(received.pages.at(-1), { path: "NHD_VW_SC1", page: "P6" });

    // While Combined is pending, tapping the device's Split scene recalls it again
    before = mark();
    sendPanel("NHD_VW_SC2", "Push");
    await waitForEmit(before, "Split scene recall while Combined is pending", { scene: 1, pages: 1 });
    assert.deepEqual(received.scene.at(-1), { wall: "MainWall", scene: "Split" });
    assert.equal(received.scene.length, 2);
  });

  it("P5 scene tap recalls the scene when the wall's active scene is unknown", async () => {
    const { received, mark, waitForEmit } = await loadVideowall({}, wallState(undefined));
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    sendPanel("NHD_VW_SC2", "Push");
    await waitForEmit(before, "MainWall selection and Split scene recall", { count: 2, scene: 1, pages: 2 });
    assert.deepEqual(received.scene, [{ wall: "MainWall", scene: "Split" }]);
    assert.deepEqual(received.pages.at(-1), { path: "NHD_VW_SC2", page: "P6" });
  });

  it("P6 Combined scene shows only its Logical Screen and routes it on Push (Port 1)", async () => {
    const { received, config, mark, waitForEmit } = await loadVideowall({}, wallState({ type: "scene", name: "Combined" }));
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    sendPanel("NHD_VW_SC1", "Push");
    sendPanel("NHD_VW_IN2", "Push");
    await waitForEmit(before, "MainWall Combined scene with IN2 selected", { count: 3, pages: 2 });
    assert.deepEqual(targets(received), [["Full", "Media", 1]]);

    before = mark();
    sendPanel("NHD_VW_TG1", "Push");
    await waitForEmit(before, "Combined Logical Screen route output", { lscreen: 1 });
    assert.deepEqual(received.lscreen, [{ wall: "MainWall", scene: "Combined", lscreen: "Full", input: 2 }]);
    assert.deepEqual(targets(received), [["Full", "Laptop", 2]]);

    // Release after a Logical Screen Push does nothing more; nor does an empty slot
    sendPanel("NHD_VW_TG1", "Release");
    await tap("NHD_VW_TG2");
    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.equal(received.lscreen.length, 1);
    assert.deepEqual(received.route, []);
    assert.deepEqual(received.clear, []);
  });

  it("P6 Split scene lists every wall decoder: tap routes (Port 2), hold clears (Port 3)", async () => {
    const { received, config, mark, waitForEmit } = await loadVideowall({ CLEAR_HOLD_MS: 60 }, wallState({ type: "scene", name: "Split" }));
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    sendPanel("NHD_VW_SC2", "Push");
    await waitForEmit(before, "MainWall Split scene target list", { count: 2, pages: 2 });
    assert.deepEqual(targets(received), [
      ["TL", "Media", 2],
      ["TR", "Media", 2],
      ["BL", "Laptop", 1],
      ["BR", "Unrouted", 1],
    ]);

    before = mark();
    sendPanel("NHD_VW_IN3", "Push");
    await waitForEmit(before, "IN3 selection feedback");
    before = mark();
    await tap("NHD_VW_TG4");
    await waitForEmit(before, "NHD_VW_TG4 route output", { route: 1 });
    assert.deepEqual(received.route, [{ input: 3, output: 4, stream: "all" }]);
    assert.deepEqual(received.clear, []);
    assert.deepEqual(received.lscreen, []);
    assert.deepEqual(received.byPath.NHD_VW_TG4, { status: 2, text1: "BR", text2: "BluRay", value: "" });

    before = mark();
    sendPanel("NHD_VW_TG1", "Push");
    await waitForEmit(before, "NHD_VW_TG1 hold clear output", { clear: 1 });
    assert.deepEqual(received.clear, [{ output: 1, stream: "all" }]);
    assert.deepEqual(received.byPath.NHD_VW_TG1, { status: 1, text1: "TL", text2: "Unrouted", value: "" });
    sendPanel("NHD_VW_TG1", "Release");
    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.equal(received.route.length, 1, "release after a hold does not route");
  });

  it("P6 Hybrid scene mixes its Logical Screens with the uncovered decoders in one grid", async () => {
    const { received, mark, waitForEmit } = await loadVideowall({}, wallState({ type: "scene", name: "Hybrid" }));
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall Hybrid target list", { pages: 1 });
    // Logical Screens alphabetically, then decoders 3 and 4 (TopTwo covers 1 and 2)
    assert.deepEqual(targets(received), [
      ["Side", "RawAlias", 1],
      ["TopTwo", "BluRay", 1],
      ["BL", "Laptop", 1],
      ["BR", "Unrouted", 1],
    ]);

    before = mark();
    sendPanel("NHD_VW_IN2", "Push");
    sendPanel("NHD_VW_TG2", "Push");
    await waitForEmit(before, "Hybrid TopTwo Logical Screen route", { count: 2, lscreen: 1 });
    assert.deepEqual(received.lscreen, [{ wall: "MainWall", scene: "Hybrid", lscreen: "TopTwo", input: 2 }]);
    before = mark();
    await tap("NHD_VW_TG4");
    await waitForEmit(before, "Hybrid decoder 4 route output", { route: 1 });
    assert.deepEqual(received.route, [{ input: 2, output: 4, stream: "all" }]);
    assert.deepEqual(targets(received), [
      ["Side", "RawAlias", 1],
      ["TopTwo", "Laptop", 2],
      ["BL", "Laptop", 2],
      ["BR", "Laptop", 2],
    ]);
  });

  it("reverts optimistic scene, Logical Screen and decoder feedback on timeout and clears it on confirmation", async () => {
    const state = wallState({ type: "scene", name: "Split" });
    const { received, globalCtx, config, mark, waitForEmit } = await loadVideowall({ EXPECT_TIMEOUT_MS: 120 }, state);
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    sendPanel("NHD_VW_IN2", "Push");
    await waitForEmit(before, "MainWall selection and IN2 selection", { count: 2, pages: 1 });

    // Decoder route reverts without confirmation
    before = mark();
    await tap("NHD_VW_TG4");
    await waitForEmit(before, "optimistic decoder route feedback", { route: 1 });
    assert.equal(received.byPath.NHD_VW_TG4.text2, "Laptop");
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "unrelated nhd.routes refresh");
    assert.equal(received.byPath.NHD_VW_TG4.text2, "Laptop", "unrelated refresh keeps pending state");
    before = mark();
    await waitForEmit(before, "decoder route timeout reversion");
    assert.equal(received.byPath.NHD_VW_TG4.text2, "Unrouted");

    // Confirmed route clears its timer
    before = mark();
    await tap("NHD_VW_TG4");
    await waitForEmit(before, "second decoder route output", { route: 1 });
    globalCtx.set("nhd", { ...state, routes: { video: { ...state.routes.video, out4: "in2" } } });
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "route confirmation refresh");
    const countAfterConfirm = received.feedback.length;
    await wait(config.EXPECT_TIMEOUT_MS + NO_SEND_MARGIN_MS);
    assert.equal(received.feedback.length, countAfterConfirm);

    // Scene and Logical Screen revert to the device's Split scene
    before = mark();
    sendPanel("NHD_VW_SC1", "Push");
    sendPanel("NHD_VW_TG1", "Push");
    await waitForEmit(before, "optimistic scene and Logical Screen feedback", { count: 2, scene: 1, lscreen: 1, pages: 1 });
    assert.equal(received.byPath.NHD_VW_SC1.status, 2);
    assert.deepEqual(targets(received), [["Full", "Laptop", 2]]);
    before = mark();
    await waitForEmit(before, "scene and Logical Screen timeout reversion", { count: 2 });
    assert.equal(received.byPath.NHD_VW_SC1.status, 1);
    assert.equal(received.byPath.NHD_VW_SC2.status, 2);
    assert.equal(received.byPath.NHD_VW_TG1.text1, "TL");
    assert.equal(received.pages.length, 2, "timeouts never send page");
  });

  it("pages walls, scenes, inputs and targets and cancels holds on a target page change", async () => {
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
      { WALL_SLOTS: 2, SCENE_SLOTS: 2, IN_SLOTS: 2, TARGET_SLOTS: 3, CLEAR_HOLD_MS: 60 },
      { online: true, endpoints: { inputs, outputs }, routes: { video: {} }, videowalls }
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial paged feedback");

    assert.deepEqual(received.byPath.NHD_VW_W_NEXT, { status: 1, text1: "", text2: "1/2", value: "" });
    before = mark();
    sendPanel("NHD_VW_W_NEXT", "Push");
    await waitForEmit(before, "wall next page feedback");
    assert.equal(received.byPath.NHD_VW_W1.text1, "C");
    assert.equal(received.byPath.NHD_VW_W2.status, 3);
    assert.deepEqual(received.byPath.NHD_VW_W_PREV, { status: 1, text1: "", text2: "2/2", value: "" });
    assert.equal(received.byPath.NHD_VW_W_NEXT.status, 2);

    before = mark();
    sendPanel("NHD_VW_SC_NEXT", "Push");
    sendPanel("NHD_VW_IN_DN", "Push");
    sendPanel("NHD_VW_IN_DN", "Push");
    await waitForEmit(before, "scene and input paging feedback", { count: 3 });
    assert.equal(received.byPath.NHD_VW_SC1.text1, "S3");
    assert.equal(received.byPath.NHD_VW_SC_NEXT.status, 2);
    assert.equal(received.byPath.NHD_VW_IN1.text2, "IN5");
    assert.equal(received.byPath.NHD_VW_IN_DN.text2, "3/3");

    // 1 Logical Screen + 7 uncovered decoders = 8 targets over 3 pages
    assert.equal(received.byPath.NHD_VW_TG1.text1, "Left");
    assert.equal(received.byPath.NHD_VW_TG2.text1, "D2");
    assert.equal(received.byPath.NHD_VW_TG_NEXT.text2, "1/3");
    sendPanel("NHD_VW_TG1", "Push");
    await wait(10);
    sendPanel("NHD_VW_TG3", "Push");
    before = mark();
    sendPanel("NHD_VW_TG_NEXT", "Push");
    await waitForEmit(before, "target next page cancelling hold");
    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, [], "page change cancels the pending hold");
    sendPanel("NHD_VW_TG3", "Release");
    before = mark();
    sendPanel("NHD_VW_TG_NEXT", "Push");
    await waitForEmit(before, "final target page feedback");
    assert.equal(received.byPath.NHD_VW_TG1.text1, "D7");
    assert.equal(received.byPath.NHD_VW_TG3.status, 3);
    assert.equal(received.byPath.NHD_VW_TG_NEXT.status, 2);

    // Selecting a wall resets the scene and target pages
    before = mark();
    sendPanel("NHD_VW_W_PREV", "Push");
    sendPanel("NHD_VW_W1", "Push");
    await waitForEmit(before, "wall re-selection resetting scene and target pages", { count: 2, pages: 1 });
    assert.equal(received.byPath.NHD_VW_SC1.text1, "S1");
    assert.equal(received.byPath.NHD_VW_TG1.text1, "Left");
  });

  it("handles offline state, custom prefixes and page IDs, and clears timers on unload", async () => {
    const state = wallState({ type: "scene", name: "Split" });
    state.online = false;
    const { received, config, mark, waitForEmit } = await loadVideowall(
      { PREFIX: "nhd2", PATH_PREFIX: "VW2", SCENES_PAGE: "Scenes", ROUTE_PAGE: "Route", CLEAR_HOLD_MS: 60 },
      state,
      "nhd2"
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial offline feedback");
    before = mark();
    sendPanel("VW2_W2", "Push");
    await waitForEmit(before, "custom prefix wall selection and Scenes page flip", { pages: 1 });
    assert.deepEqual(received.pages, [{ path: "VW2_W2", page: "Scenes" }]);
    assert.equal(received.byPath.VW2_SC2.status, 1, "offline -> no active highlight");
    assert.deepEqual(received.byPath.VW2_TG1, { status: 1, text1: "TL", text2: "Offline", value: "" });
    assert.equal(received.status.at(-1).fill, "red");

    before = mark();
    sendPanel("VW2_SC2", "Push");
    await waitForEmit(before, "custom prefix scene selection and Route page flip", { pages: 1 });
    assert.deepEqual(received.pages.at(-1), { path: "VW2_SC2", page: "Route" });

    sendPanel("VW2_TG1", "Push");
    await helper.unload();
    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, []);
  });

  it("cancels an active decoder hold on external scene change so no stale clear fires at CLEAR_HOLD_MS", async () => {
    const { received, globalCtx, config, mark, waitForEmit } = await loadVideowall(
      { CLEAR_HOLD_MS: 200 },
      wallState({ type: "scene", name: "Split" })
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall Split target list", { pages: 1 });
    assert.equal(received.byPath.NHD_VW_TG1.text1, "TL");

    // Queue a same-scene refresh as a FIFO barrier so TG1 Push runs before globalCtx mutates.
    before = mark();
    sendPanel("NHD_VW_TG1", "Push");
    sendRefresh("sync");
    await waitForEmit(before, "TG1 decoder hold Push barrier");

    globalCtx.set("nhd", wallState({ type: "scene", name: "Combined" }));
    before = mark();
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "Combined scene refresh feedback");
    assert.equal(received.byPath.NHD_VW_TG1.text1, "Full");

    before = mark();
    sendPanel("NHD_VW_TG1", "Push");
    await waitForEmit(before, "Combined Logical Screen route output", { lscreen: 1 });

    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, [], "stale hold timer must not clear out1 after scene change");
  });

  it("cancels an active decoder hold on external scene change so Release emits no stale route", async () => {
    const { received, globalCtx, config, mark, waitForEmit } = await loadVideowall(
      { CLEAR_HOLD_MS: 200 },
      wallState({ type: "scene", name: "Split" })
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall Split target list", { pages: 1 });
    assert.equal(received.byPath.NHD_VW_TG1.text1, "TL");

    before = mark();
    sendPanel("NHD_VW_TG1", "Push");
    sendRefresh("sync");
    await waitForEmit(before, "TG1 decoder hold Push barrier");

    globalCtx.set("nhd", wallState({ type: "scene", name: "Combined" }));
    before = mark();
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "Combined scene refresh feedback");
    assert.equal(received.byPath.NHD_VW_TG1.text1, "Full");

    sendPanel("NHD_VW_TG1", "Release");

    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.route, [], "Release after external scene change must not route old decoder out1");
    assert.deepEqual(received.clear, [], "cancelled hold timer must not clear old decoder out1");
  });

  it("cancels an active decoder hold when the active scene changes without a prior refresh", async () => {
    const { received, globalCtx, config, mark, waitForEmit } = await loadVideowall(
      { CLEAR_HOLD_MS: 200 },
      wallState({ type: "scene", name: "Split" })
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial wall feedback");
    before = mark();
    sendPanel("NHD_VW_W2", "Push");
    await waitForEmit(before, "MainWall Split target list", { pages: 1 });

    // Silent global state change before Push on the new Logical Screen
    before = mark();
    sendPanel("NHD_VW_TG1", "Push");
    sendRefresh("sync");
    await waitForEmit(before, "TG1 decoder hold Push barrier");
    globalCtx.set("nhd", wallState({ type: "scene", name: "Combined" }));
    before = mark();
    sendPanel("NHD_VW_TG1", "Push");
    await waitForEmit(before, "Combined Logical Screen route without prior refresh", { lscreen: 1 });
    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, [], "Push on new Logical Screen must cancel stale hold");

    // Silent global state change leaving TG1 empty before CLEAR_HOLD_MS
    globalCtx.set("nhd", wallState({ type: "scene", name: "Split" }));
    before = mark();
    sendRefresh("nhd.videowalls");
    await waitForEmit(before, "restore Split scene");
    before = mark();
    sendPanel("NHD_VW_TG1", "Push");
    sendRefresh("sync");
    await waitForEmit(before, "second TG1 decoder hold Push barrier");
    const removedOutputs = wallState({ type: "scene", name: "Split" });
    removedOutputs.videowalls.MainWall.outputs = {};
    removedOutputs.videowallOutputs = {};
    globalCtx.set("nhd", removedOutputs);
    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, [], "hold timer must not clear removed decoder");
    sendPanel("NHD_VW_TG1", "Release");
    await wait(config.CLEAR_HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.route, [], "Release on removed decoder must not route");
  });

  it("shows empty grids when there are no walls", async () => {
    const { received, mark, waitForEmit } = await loadVideowall({}, { online: true, endpoints: { inputs: {} }, videowalls: {} });
    const before = mark();
    sendRefresh();
    await waitForEmit(before, "empty grid feedback");
    assert.deepEqual(received.byPath.NHD_VW_W1, { status: 3, text1: "", text2: "", value: "" });
    assert.equal(received.byPath.NHD_VW_SC1.status, 3);
    assert.equal(received.byPath.NHD_VW_TG1.status, 3);
    assert.equal(received.status.at(-1).text, "no wall | no scene | none");
  });
});
