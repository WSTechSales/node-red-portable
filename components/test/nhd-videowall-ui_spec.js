"use strict";

const assert = require("node:assert/strict");
const helper = require("node-red-node-test-helper");
const functionNode = require("@node-red/nodes/core/function/10-function.js");
const statusNode = require("@node-red/nodes/core/common/25-status.js");
const definitions = require("../nhd-videowall-ui.json");
const template = definitions.find(n => n.type === "subflow");

helper.init(require.resolve("node-red"));

function envList(values) {
  const types = { SCENE_SLOTS: "num", IN_SLOTS: "num", LSCREEN_SLOTS: "num", EXPECT_TIMEOUT_MS: "num" };
  return Object.entries(values).map(([name, value]) => ({
    name,
    type: types[name] || "str",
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
      wires: [["sceneOut"], ["lscreenOut"], ["routeOut"], ["feedback"]],
    },
    { id: "sceneOut", type: "helper", z: "tab", x: 420, y: 40, wires: [] },
    { id: "lscreenOut", type: "helper", z: "tab", x: 420, y: 80, wires: [] },
    { id: "routeOut", type: "helper", z: "tab", x: 420, y: 120, wires: [] },
    { id: "feedback", type: "helper", z: "tab", x: 420, y: 160, wires: [] },
    { id: "watch", type: "status", z: "tab", x: 240, y: 220, scope: ["ui"], wires: [["statusOut"]] },
    { id: "statusOut", type: "helper", z: "tab", x: 420, y: 220, wires: [] },
  ];
  await helper.load([functionNode, statusNode], flow);

  const inNode = helper.getNode("input");
  if (nhdState !== null) {
    inNode.context().global.set(prefix, nhdState);
  }

  const received = { scene: [], lscreen: [], route: [], feedback: [], byPath: {}, status: [] };
  helper.getNode("sceneOut").on("input", msg => received.scene.push({ wall: msg.wall, scene: msg.scene }));
  helper.getNode("lscreenOut").on("input", msg => {
    received.lscreen.push({ wall: msg.wall, scene: msg.scene, lscreen: msg.lscreen, input: msg.input });
  });
  helper.getNode("routeOut").on("input", msg => {
    received.route.push({ input: msg.input, output: msg.output, stream: msg.stream });
  });
  helper.getNode("feedback").on("input", msg => {
    received.feedback.push({ path: msg.path, payload: { ...msg.payload } });
    received.byPath[msg.path] = { ...msg.payload };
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

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

describe("nhd-videowall-ui component subflow", function () {
  before(() => helper.startServer());
  after(() => helper.stopServer());
  afterEach(() => helper.unload());

  const baseState = () => ({
    online: true,
    endpoints: {
      inputs: {
        "1": "IN1-Media",
        "2": "IN2-Laptop",
        "3": "IN3OUT6-BluRay-Lounge",
        "10": "IN10-AppleTV",
      },
    },
    videowalls: {
      OfficeVW: {
        scenes: ["Full", "Split_2x1", "Quad", "Extra"],
        active: { type: "scene", name: "Split_2x1" },
        lscreens: {
          Full_Main: "in1",
          Split_2x1_Left: "in1",
          Split_2x1_Right: "in3",
          Split_2x1_Aux: "RawAlias",
          Split_2x1_Extra: "in2",
        },
      },
      LobbyVW: {
        scenes: ["Welcome"],
        lscreens: { Welcome_Main: "in2" },
      },
    },
  });

  it("sorts walls alphabetically, cycles walls, and filters logical screens by active scene", async () => {
    const { received } = await loadVideowall({}, baseState());
    sendRefresh();
    await wait(20);

    // LobbyVW comes before OfficeVW alphabetically
    assert.deepEqual(received.byPath.NHD_VW_WALL, { status: 1, text1: "LobbyVW", text2: "Switch wall (1/2)", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC1, { status: 2, text1: "Welcome", text2: "", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC2, { status: 3, text1: "", text2: "", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_LS1, { status: 1, text1: "Main", text2: "Laptop", value: "" });

    // Cycle to OfficeVW
    sendPanel("NHD_VW_WALL", "Push");
    await wait(20);
    assert.deepEqual(received.byPath.NHD_VW_WALL, { status: 1, text1: "OfficeVW", text2: "Switch wall (2/2)", value: "" });
    assert.equal(received.byPath.NHD_VW_SC1.status, 1);
    assert.equal(received.byPath.NHD_VW_SC2.status, 2); // Split_2x1 active
    assert.deepEqual(received.byPath.NHD_VW_LS1, { status: 2, text1: "Left", text2: "Media", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_LS2, { status: 1, text1: "Right", text2: "BluRay", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_LS3, { status: 1, text1: "Aux", text2: "RawAlias", value: "" });
    assert.equal(received.byPath.NHD_VW_LS_DN.status, 1);
    assert.equal(received.byPath.NHD_VW_LS_DN.text2, "1/2");
  });

  it("recalls scenes and routes selected input to logical screens (Push only)", async () => {
    const { received } = await loadVideowall({}, baseState());
    sendRefresh();
    await wait(20);
    sendPanel("NHD_VW_WALL", "Push"); // OfficeVW
    await wait(20);

    // Release events are ignored
    sendPanel("NHD_VW_SC1", "Release");
    sendPanel("NHD_VW_LS1", "Release");
    await wait(20);
    assert.deepEqual(received.scene, []);
    assert.deepEqual(received.lscreen, []);

    // Select input 3 (BluRay) and route to logical screen 1 (Split_2x1 / Left)
    sendPanel("NHD_VW_IN3", "Push");
    await wait(20);
    assert.equal(received.byPath.NHD_VW_IN3.status, 2);
    assert.equal(received.byPath.NHD_VW_LS2.status, 2); // Right is already on in3

    sendPanel("NHD_VW_LS1", "Push");
    await wait(20);
    assert.deepEqual(received.lscreen, [{ wall: "OfficeVW", scene: "Split_2x1", lscreen: "Left", input: 3 }]);
    assert.equal(received.byPath.NHD_VW_LS1.status, 2); // Optimistic feedback
    assert.equal(received.byPath.NHD_VW_LS1.text2, "BluRay");

    // Recall scene 1 ("Full") -> optimistic scene highlight and Column 3 switches to Full_Main
    sendPanel("NHD_VW_SC1", "Push");
    await wait(20);
    assert.deepEqual(received.scene, [{ wall: "OfficeVW", scene: "Full" }]);
    assert.equal(received.byPath.NHD_VW_SC1.status, 2);
    assert.equal(received.byPath.NHD_VW_LS1.text1, "Main");
    assert.equal(received.byPath.NHD_VW_LS2.status, 3);
  });

  it("pages scenes, inputs, and logical screens", async () => {
    const { received } = await loadVideowall({}, baseState());
    sendRefresh();
    await wait(20);
    sendPanel("NHD_VW_WALL", "Push"); // OfficeVW (4 scenes, 4 inputs, 4 Split_2x1 lscreens)
    await wait(20);

    sendPanel("NHD_VW_SC_DN", "Push");
    sendPanel("NHD_VW_IN_DN", "Push");
    sendPanel("NHD_VW_LS_DN", "Push");
    await wait(20);

    assert.equal(received.byPath.NHD_VW_SC1.text1, "Extra");
    assert.equal(received.byPath.NHD_VW_SC2.status, 3);
    assert.equal(received.byPath.NHD_VW_SC_UP.status, 1);
    assert.equal(received.byPath.NHD_VW_SC_DN.status, 2);

    assert.equal(received.byPath.NHD_VW_IN1.text1, "AppleTV");
    assert.equal(received.byPath.NHD_VW_IN1.text2, "IN10");
    assert.equal(received.byPath.NHD_VW_IN_UP.status, 1);
    assert.equal(received.byPath.NHD_VW_IN_DN.status, 2);

    assert.equal(received.byPath.NHD_VW_LS1.text1, "Extra");
    assert.equal(received.byPath.NHD_VW_LS1.text2, "Laptop");
    assert.equal(received.byPath.NHD_VW_LS_UP.status, 1);
    assert.equal(received.byPath.NHD_VW_LS_DN.status, 2);

    // Route IN10 to Split_2x1_Extra
    sendPanel("NHD_VW_IN1", "Push");
    sendPanel("NHD_VW_LS1", "Push");
    await wait(20);
    assert.deepEqual(received.lscreen, [{ wall: "OfficeVW", scene: "Split_2x1", lscreen: "Extra", input: 10 }]);
  });

  it("disables wall button when <=1 wall, handles offline state, and falls back when no lscreen matches active scene", async () => {
    const state = {
      online: false,
      endpoints: { inputs: { "1": "IN1-PC" } },
      videowalls: {
        SingleVW: {
          scenes: ["EmptyScene", "Other"],
          active: { type: "scene", name: "EmptyScene" },
          lscreens: { Other_A: "in1" },
        },
      },
    };
    const { received } = await loadVideowall({ PREFIX: "nhd_alt", PATH_PREFIX: "VW2" }, state, "nhd_alt");
    sendRefresh();
    await wait(20);

    assert.deepEqual(received.byPath.VW2_WALL, { status: 2, text1: "SingleVW", text2: "Video Wall", value: "" });
    assert.equal(received.byPath.VW2_SC1.status, 1); // offline -> no active highlight
    assert.equal(received.byPath.VW2_LS1.text1, "A");
    assert.equal(received.byPath.VW2_LS1.text2, "Offline");
    assert.equal(received.status.at(-1).fill, "red");
  });

  it("shows No Video Wall when videowalls is empty", async () => {
    const { received } = await loadVideowall({}, { online: true, endpoints: { inputs: {} }, videowalls: {} });
    sendRefresh();
    await wait(20);
    assert.deepEqual(received.byPath.NHD_VW_WALL, { status: 2, text1: "No Video Wall", text2: "", value: "" });
  });

  it("routes Split-mode displays on Port 2 and Combined logical screens on Port 1 with optimistic pending & reversion", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-Media", "2": "IN2-Laptop" },
        outputs: { "1": "OUT1-TL", "2": "OUT2-TR", "3": "OUT3-BL", "4": "OUT4-BR" },
      },
      routes: {
        video: { out1: "in1", out2: "in2", out3: "null", out4: "in1" },
      },
      videowallOutputs: { "1": true, "2": true, "3": true, "4": true },
      videowalls: {
        MainWall: {
          scenes: ["Combined", "Split"],
          active: { type: "scene", name: "Split" },
          lscreens: { Combined_Main: "in1" },
          outputs: { "2": true, "1": true, "4": true, "3": true },
        },
      },
    };
    const { received, globalCtx } = await loadVideowall({ LSCREEN_SLOTS: 4, EXPECT_TIMEOUT_MS: 120 }, state);
    sendRefresh();
    await wait(20);

    // Split scene has no lscreens -> Column 3 lists wall outputs sorted numerically
    assert.deepEqual(received.byPath.NHD_VW_WALL, { status: 2, text1: "MainWall", text2: "Video Wall", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_LS1, { status: 2, text1: "TL", text2: "Media", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_LS2, { status: 1, text1: "TR", text2: "Laptop", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_LS3, { status: 1, text1: "BL", text2: "Unrouted", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_LS4, { status: 2, text1: "BR", text2: "Media", value: "" });

    // Select IN2 and tap LS3 (OUT3-BL) -> emits on Port 2 (Route display) with instant optimistic feedback
    sendPanel("NHD_VW_IN2", "Push");
    await wait(15);
    sendPanel("NHD_VW_LS3", "Push");
    await wait(20);
    assert.deepEqual(received.route, [{ input: 2, output: 3, stream: "all" }]);
    assert.deepEqual(received.lscreen, []);
    assert.equal(received.byPath.NHD_VW_LS3.status, 2);
    assert.equal(received.byPath.NHD_VW_LS3.text2, "Laptop");

    // Without device confirmation, reverts to "Unrouted" after EXPECT_TIMEOUT_MS
    await wait(130);
    assert.equal(received.byPath.NHD_VW_LS3.status, 1);
    assert.equal(received.byPath.NHD_VW_LS3.text2, "Unrouted");

    // Tap LS3 again and confirm via global.nhd update
    sendPanel("NHD_VW_LS3", "Push");
    await wait(20);
    assert.equal(received.byPath.NHD_VW_LS3.text2, "Laptop");
    const confirmedState = {
      ...state,
      routes: { video: { out1: "in1", out2: "in2", out3: "in2", out4: "in1" } },
    };
    globalCtx.set("nhd", confirmedState);
    sendRefresh("nhd.routes");
    await wait(20);
    const countAfterConfirm = received.feedback.length;
    await wait(140);
    assert.equal(received.feedback.length, countAfterConfirm); // timer was cleared on confirmation

    // Switch to Combined scene -> optimistic highlight, Column 3 shows Main, tap routes on Port 1
    sendPanel("NHD_VW_SC1", "Push");
    await wait(20);
    assert.deepEqual(received.scene, [{ wall: "MainWall", scene: "Combined" }]);
    assert.equal(received.byPath.NHD_VW_SC1.status, 2);
    assert.equal(received.byPath.NHD_VW_LS1.text1, "Main");
    assert.equal(received.byPath.NHD_VW_LS1.text2, "Media");

    sendPanel("NHD_VW_LS1", "Push");
    await wait(20);
    assert.deepEqual(received.lscreen, [{ wall: "MainWall", scene: "Combined", lscreen: "Main", input: 2 }]);
    assert.equal(received.byPath.NHD_VW_LS1.status, 2);
    assert.equal(received.byPath.NHD_VW_LS1.text2, "Laptop");

    // Without confirmation, both pendingScene and pendingLscreen revert to device truth ("Split")
    await wait(140);
    assert.equal(received.byPath.NHD_VW_SC2.status, 2);
    assert.equal(received.byPath.NHD_VW_LS1.text1, "TL");
  });

  it("falls back to nhd.videowallOutputs for Split mode when vw.outputs is absent", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-PC" },
        outputs: { "5": "OUT5-Left", "6": "OUT6-Right" },
      },
      routes: { video: { out5: "in1", out6: "null" } },
      videowallOutputs: { "6": true, "5": true },
      videowalls: {
        WallA: {
          scenes: ["Split"],
          active: { type: "scene", name: "Split" },
          lscreens: {},
        },
      },
    };
    const { received } = await loadVideowall({}, state);
    sendRefresh();
    await wait(20);
    assert.deepEqual(received.byPath.NHD_VW_LS1, { status: 2, text1: "Left", text2: "PC", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_LS2, { status: 1, text1: "Right", text2: "Unrouted", value: "" });

    sendPanel("NHD_VW_LS2", "Push");
    await wait(20);
    assert.deepEqual(received.route, [{ input: 1, output: 6, stream: "all" }]);
    assert.equal(received.byPath.NHD_VW_LS2.status, 2);
    assert.equal(received.byPath.NHD_VW_LS2.text2, "PC");
  });
});
