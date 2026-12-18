"use strict";

const assert = require("node:assert/strict");
const helper = require("node-red-node-test-helper");
const functionNode = require("@node-red/nodes/core/function/10-function.js");
const statusNode = require("@node-red/nodes/core/common/25-status.js");
const definitions = require("../nhd-videowall-ui.json");
const template = definitions.find(n => n.type === "subflow");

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
  helper.getNode("sceneOut").on("input", msg => received.scene.push({ wall: msg.wall, scene: msg.scene }));
  helper.getNode("lscreenOut").on("input", msg => {
    received.lscreen.push({ wall: msg.wall, scene: msg.scene, lscreen: msg.lscreen, input: msg.input });
  });
  helper.getNode("routeOut").on("input", msg => {
    received.route.push({ input: msg.input, output: msg.output, stream: msg.stream });
  });
  helper.getNode("clearOut").on("input", msg => received.clear.push({ output: msg.output, stream: msg.stream }));
  helper.getNode("feedback").on("input", msg => {
    received.feedback.push({ path: msg.path, payload: { ...msg.payload } });
    const { page, ...rest } = msg.payload;
    received.byPath[msg.path] = rest;
    if (page !== undefined) received.pages.push({ path: msg.path, page });
  });
  helper.getNode("statusOut").on("input", msg => {
    if (msg.status) received.status.push({ ...msg.status });
  });
  return { received, globalCtx: inNode.context().global };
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
  await wait(20);
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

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
  before(() => helper.startServer());
  after(() => helper.stopServer());
  afterEach(() => helper.unload());

  it("P4 lists walls with scene counts and a wall tap selects it and flips to P5", async () => {
    const { received } = await loadVideowall({}, wallState({ type: "scene", name: "Split" }));
    sendRefresh();
    await wait(20);

    assert.deepEqual(received.byPath.NHD_VW_W1, { status: 2, text1: "LobbyWall", text2: "1 scene", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_W2, { status: 1, text1: "MainWall", text2: "3 scenes", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_W3, { status: 3, text1: "", text2: "", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_W_PREV, { status: 2, text1: "", text2: "1/1", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC1, { status: 2, text1: "Welcome", text2: "LobbyWall", value: "" });
    assert.deepEqual(received.pages, [], "background refresh never sends page");

    sendPanel("NHD_VW_W2", "Push");
    await wait(20);
    assert.deepEqual(received.pages, [{ path: "NHD_VW_W2", page: "P5" }]);
    assert.equal(received.byPath.NHD_VW_W1.status, 1);
    assert.equal(received.byPath.NHD_VW_W2.status, 2);
    assert.deepEqual(received.byPath.NHD_VW_SC1, { status: 1, text1: "Combined", text2: "MainWall", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC2, { status: 2, text1: "Split", text2: "MainWall", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC3, { status: 1, text1: "Hybrid", text2: "MainWall", value: "" });
    assert.equal(received.byPath.NHD_VW_SC4.status, 3);
    assert.deepEqual(received.scene, []);

    // Release and empty slots do nothing; a later refresh sends no page
    sendPanel("NHD_VW_W1", "Release");
    sendPanel("NHD_VW_W3", "Push");
    sendRefresh("nhd.videowalls");
    await wait(20);
    assert.equal(received.pages.length, 1);
    assert.equal(received.byPath.NHD_VW_W2.status, 2);
  });

  it("P5 scene tap recalls the scene, shows it active at once and flips to P6", async () => {
    const { received } = await loadVideowall({}, wallState({ type: "scene", name: "Split" }));
    sendRefresh();
    await wait(20);
    sendPanel("NHD_VW_W2", "Push");
    await wait(20);

    sendPanel("NHD_VW_SC1", "Push");
    await wait(20);
    assert.deepEqual(received.scene, [{ wall: "MainWall", scene: "Combined" }]);
    assert.deepEqual(received.pages.at(-1), { path: "NHD_VW_SC1", page: "P6" });
    assert.equal(received.byPath.NHD_VW_SC1.status, 2);
    assert.equal(received.byPath.NHD_VW_SC2.status, 1);
    assert.deepEqual(targets(received), [["Full", "Media", 2]]);
    assert.equal(received.status.at(-1).text, "MainWall | Combined | IN1");
  });

  it("P5 tap on the already-active scene flips to P6 without resending scene active", async () => {
    const { received } = await loadVideowall({}, wallState({ type: "scene", name: "Split" }));
    sendRefresh();
    await wait(20);
    sendPanel("NHD_VW_W2", "Push");
    await wait(20);

    // Active scene: navigate only, so live Split-mode routes are not reset
    sendPanel("NHD_VW_SC2", "Push");
    await wait(20);
    assert.deepEqual(received.scene, []);
    assert.deepEqual(received.pages.at(-1), { path: "NHD_VW_SC2", page: "P6" });
    assert.equal(received.byPath.NHD_VW_SC2.status, 2);
    assert.equal(targets(received).length, 4);

    // A different scene still recalls and flips
    sendPanel("NHD_VW_SC1", "Push");
    await wait(20);
    assert.deepEqual(received.scene, [{ wall: "MainWall", scene: "Combined" }]);
    assert.deepEqual(received.pages.at(-1), { path: "NHD_VW_SC1", page: "P6" });

    // While Combined is pending, tapping the device's Split scene recalls it again
    sendPanel("NHD_VW_SC2", "Push");
    await wait(20);
    assert.deepEqual(received.scene.at(-1), { wall: "MainWall", scene: "Split" });
    assert.equal(received.scene.length, 2);
  });

  it("P5 scene tap recalls the scene when the wall's active scene is unknown", async () => {
    const { received } = await loadVideowall({}, wallState(undefined));
    sendRefresh();
    await wait(20);
    sendPanel("NHD_VW_W2", "Push");
    sendPanel("NHD_VW_SC2", "Push");
    await wait(20);
    assert.deepEqual(received.scene, [{ wall: "MainWall", scene: "Split" }]);
    assert.deepEqual(received.pages.at(-1), { path: "NHD_VW_SC2", page: "P6" });
  });

  it("P6 Combined scene shows only its Logical Screen and routes it on Push (Port 1)", async () => {
    const { received } = await loadVideowall({}, wallState({ type: "scene", name: "Combined" }));
    sendRefresh();
    await wait(20);
    sendPanel("NHD_VW_W2", "Push");
    sendPanel("NHD_VW_SC1", "Push");
    sendPanel("NHD_VW_IN2", "Push");
    await wait(20);
    assert.deepEqual(targets(received), [["Full", "Media", 1]]);

    sendPanel("NHD_VW_TG1", "Push");
    await wait(20);
    assert.deepEqual(received.lscreen, [{ wall: "MainWall", scene: "Combined", lscreen: "Full", input: 2 }]);
    assert.deepEqual(targets(received), [["Full", "Laptop", 2]]);

    // Release after a Logical Screen Push does nothing more; nor does an empty slot
    sendPanel("NHD_VW_TG1", "Release");
    await tap("NHD_VW_TG2");
    await wait(20);
    assert.equal(received.lscreen.length, 1);
    assert.deepEqual(received.route, []);
    assert.deepEqual(received.clear, []);
  });

  it("P6 Split scene lists every wall decoder: tap routes (Port 2), hold clears (Port 3)", async () => {
    const { received } = await loadVideowall({ CLEAR_HOLD_MS: 60 }, wallState({ type: "scene", name: "Split" }));
    sendRefresh();
    await wait(20);
    sendPanel("NHD_VW_W2", "Push");
    sendPanel("NHD_VW_SC2", "Push");
    await wait(20);
    assert.deepEqual(targets(received), [
      ["TL", "Media", 2],
      ["TR", "Media", 2],
      ["BL", "Laptop", 1],
      ["BR", "Unrouted", 1],
    ]);

    sendPanel("NHD_VW_IN3", "Push");
    await wait(20);
    await tap("NHD_VW_TG4");
    assert.deepEqual(received.route, [{ input: 3, output: 4, stream: "all" }]);
    assert.deepEqual(received.clear, []);
    assert.deepEqual(received.lscreen, []);
    assert.deepEqual(received.byPath.NHD_VW_TG4, { status: 2, text1: "BR", text2: "BluRay", value: "" });

    sendPanel("NHD_VW_TG1", "Push");
    await wait(90);
    assert.deepEqual(received.clear, [{ output: 1, stream: "all" }]);
    assert.deepEqual(received.byPath.NHD_VW_TG1, { status: 1, text1: "TL", text2: "Unrouted", value: "" });
    sendPanel("NHD_VW_TG1", "Release");
    await wait(20);
    assert.equal(received.route.length, 1, "release after a hold does not route");
  });

  it("P6 Hybrid scene mixes its Logical Screens with the uncovered decoders in one grid", async () => {
    const { received } = await loadVideowall({}, wallState({ type: "scene", name: "Hybrid" }));
    sendRefresh();
    await wait(20);
    sendPanel("NHD_VW_W2", "Push");
    await wait(20);
    // Logical Screens alphabetically, then decoders 3 and 4 (TopTwo covers 1 and 2)
    assert.deepEqual(targets(received), [
      ["Side", "RawAlias", 1],
      ["TopTwo", "BluRay", 1],
      ["BL", "Laptop", 1],
      ["BR", "Unrouted", 1],
    ]);

    sendPanel("NHD_VW_IN2", "Push");
    sendPanel("NHD_VW_TG2", "Push");
    await wait(20);
    assert.deepEqual(received.lscreen, [{ wall: "MainWall", scene: "Hybrid", lscreen: "TopTwo", input: 2 }]);
    await tap("NHD_VW_TG4");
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
    const { received, globalCtx } = await loadVideowall({ EXPECT_TIMEOUT_MS: 120 }, state);
    sendRefresh();
    await wait(20);
    sendPanel("NHD_VW_W2", "Push");
    sendPanel("NHD_VW_IN2", "Push");
    await wait(20);

    // Decoder route reverts without confirmation
    await tap("NHD_VW_TG4");
    assert.equal(received.byPath.NHD_VW_TG4.text2, "Laptop");
    sendRefresh("nhd.routes");
    await wait(20);
    assert.equal(received.byPath.NHD_VW_TG4.text2, "Laptop", "unrelated refresh keeps pending state");
    await wait(120);
    assert.equal(received.byPath.NHD_VW_TG4.text2, "Unrouted");

    // Confirmed route clears its timer
    await tap("NHD_VW_TG4");
    globalCtx.set("nhd", { ...state, routes: { video: { ...state.routes.video, out4: "in2" } } });
    sendRefresh("nhd.routes");
    await wait(20);
    const countAfterConfirm = received.feedback.length;
    await wait(140);
    assert.equal(received.feedback.length, countAfterConfirm);

    // Scene and Logical Screen revert to the device's Split scene
    sendPanel("NHD_VW_SC1", "Push");
    sendPanel("NHD_VW_TG1", "Push");
    await wait(20);
    assert.equal(received.byPath.NHD_VW_SC1.status, 2);
    assert.deepEqual(targets(received), [["Full", "Laptop", 2]]);
    await wait(140);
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
    const { received } = await loadVideowall(
      { WALL_SLOTS: 2, SCENE_SLOTS: 2, IN_SLOTS: 2, TARGET_SLOTS: 3, CLEAR_HOLD_MS: 60 },
      { online: true, endpoints: { inputs, outputs }, routes: { video: {} }, videowalls }
    );
    sendRefresh();
    await wait(20);

    assert.deepEqual(received.byPath.NHD_VW_W_NEXT, { status: 1, text1: "", text2: "1/2", value: "" });
    sendPanel("NHD_VW_W_NEXT", "Push");
    await wait(20);
    assert.equal(received.byPath.NHD_VW_W1.text1, "C");
    assert.equal(received.byPath.NHD_VW_W2.status, 3);
    assert.deepEqual(received.byPath.NHD_VW_W_PREV, { status: 1, text1: "", text2: "2/2", value: "" });
    assert.equal(received.byPath.NHD_VW_W_NEXT.status, 2);

    sendPanel("NHD_VW_SC_NEXT", "Push");
    sendPanel("NHD_VW_IN_DN", "Push");
    sendPanel("NHD_VW_IN_DN", "Push");
    await wait(20);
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
    sendPanel("NHD_VW_TG_NEXT", "Push");
    await wait(90);
    assert.deepEqual(received.clear, [], "page change cancels the pending hold");
    sendPanel("NHD_VW_TG3", "Release");
    sendPanel("NHD_VW_TG_NEXT", "Push");
    await wait(20);
    assert.equal(received.byPath.NHD_VW_TG1.text1, "D7");
    assert.equal(received.byPath.NHD_VW_TG3.status, 3);
    assert.equal(received.byPath.NHD_VW_TG_NEXT.status, 2);

    // Selecting a wall resets the scene and target pages
    sendPanel("NHD_VW_W_PREV", "Push");
    sendPanel("NHD_VW_W1", "Push");
    await wait(20);
    assert.equal(received.byPath.NHD_VW_SC1.text1, "S1");
    assert.equal(received.byPath.NHD_VW_TG1.text1, "Left");
  });

  it("handles offline state, custom prefixes and page IDs, and clears timers on unload", async () => {
    const state = wallState({ type: "scene", name: "Split" });
    state.online = false;
    const { received } = await loadVideowall(
      { PREFIX: "nhd2", PATH_PREFIX: "VW2", SCENES_PAGE: "Scenes", ROUTE_PAGE: "Route", CLEAR_HOLD_MS: 60 },
      state,
      "nhd2"
    );
    sendRefresh();
    await wait(20);
    sendPanel("VW2_W2", "Push");
    await wait(20);
    assert.deepEqual(received.pages, [{ path: "VW2_W2", page: "Scenes" }]);
    assert.equal(received.byPath.VW2_SC2.status, 1, "offline -> no active highlight");
    assert.deepEqual(received.byPath.VW2_TG1, { status: 1, text1: "TL", text2: "Offline", value: "" });
    assert.equal(received.status.at(-1).fill, "red");

    sendPanel("VW2_SC2", "Push");
    await wait(20);
    assert.deepEqual(received.pages.at(-1), { path: "VW2_SC2", page: "Route" });

    sendPanel("VW2_TG1", "Push");
    await helper.unload();
    await wait(90);
    assert.deepEqual(received.clear, []);
  });

  it("shows empty grids when there are no walls", async () => {
    const { received } = await loadVideowall({}, { online: true, endpoints: { inputs: {} }, videowalls: {} });
    sendRefresh();
    await wait(20);
    assert.deepEqual(received.byPath.NHD_VW_W1, { status: 3, text1: "", text2: "", value: "" });
    assert.equal(received.byPath.NHD_VW_SC1.status, 3);
    assert.equal(received.byPath.NHD_VW_TG1.status, 3);
    assert.equal(received.status.at(-1).text, "no wall | no scene | none");
  });
});
