"use strict";

const assert = require("node:assert/strict");
const helper = require("node-red-node-test-helper");
const functionNode = require("@node-red/nodes/core/function/10-function.js");
const statusNode = require("@node-red/nodes/core/common/25-status.js");
const definitions = require("../nhd-videowall-ui.json");
const template = definitions.find(n => n.type === "subflow");

helper.init(require.resolve("node-red"));

function envList(values) {
  const types = { SCENE_SLOTS: "num", IN_SLOTS: "num", LSCREEN_SLOTS: "num" };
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
      wires: [["sceneOut"], ["lscreenOut"], ["feedback"]],
    },
    { id: "sceneOut", type: "helper", z: "tab", x: 420, y: 60, wires: [] },
    { id: "lscreenOut", type: "helper", z: "tab", x: 420, y: 100, wires: [] },
    { id: "feedback", type: "helper", z: "tab", x: 420, y: 140, wires: [] },
    { id: "watch", type: "status", z: "tab", x: 240, y: 200, scope: ["ui"], wires: [["statusOut"]] },
    { id: "statusOut", type: "helper", z: "tab", x: 420, y: 200, wires: [] },
  ];
  await helper.load([functionNode, statusNode], flow);

  const inNode = helper.getNode("input");
  if (nhdState !== null) {
    inNode.context().global.set(prefix, nhdState);
  }

  const received = { scene: [], lscreen: [], feedback: [], byPath: {}, status: [] };
  helper.getNode("sceneOut").on("input", msg => received.scene.push({ wall: msg.wall, scene: msg.scene }));
  helper.getNode("lscreenOut").on("input", msg => {
    received.lscreen.push({ wall: msg.wall, scene: msg.scene, lscreen: msg.lscreen, input: msg.input });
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
    assert.deepEqual(received.byPath.NHD_VW_WALL, { status: 1, text1: "LobbyVW", text2: "1/2", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC1, { status: 2, text1: "Welcome", text2: "", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_SC2, { status: 3, text1: "", text2: "", value: "" });
    assert.deepEqual(received.byPath.NHD_VW_LS1, { status: 1, text1: "Main", text2: "Laptop", value: "" });

    // Cycle to OfficeVW
    sendPanel("NHD_VW_WALL", "Push");
    await wait(20);
    assert.deepEqual(received.byPath.NHD_VW_WALL, { status: 1, text1: "OfficeVW", text2: "2/2", value: "" });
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

    // Recall scene 1 ("Full")
    sendPanel("NHD_VW_SC1", "Push");
    await wait(20);
    assert.deepEqual(received.scene, [{ wall: "OfficeVW", scene: "Full" }]);

    // Select input 3 (BluRay) and route to logical screen 2 (Split_2x1 / Right)
    sendPanel("NHD_VW_IN3", "Push");
    await wait(20);
    assert.equal(received.byPath.NHD_VW_IN3.status, 2);
    assert.equal(received.byPath.NHD_VW_LS2.status, 2); // Right is already on in3

    sendPanel("NHD_VW_LS1", "Push");
    await wait(20);
    assert.deepEqual(received.lscreen, [{ wall: "OfficeVW", scene: "Split_2x1", lscreen: "Left", input: 3 }]);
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

    assert.deepEqual(received.byPath.VW2_WALL, { status: 2, text1: "SingleVW", text2: "1/1", value: "" });
    assert.equal(received.byPath.VW2_SC1.status, 1); // offline -> no active highlight
    assert.equal(received.byPath.VW2_LS1.text1, "A");
    assert.equal(received.byPath.VW2_LS1.text2, "Offline");
    assert.equal(received.status.at(-1).fill, "red");
  });
});
