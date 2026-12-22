"use strict";

const assert = require("node:assert/strict");
const helper = require("node-red-node-test-helper");
const functionNode = require("@node-red/nodes/core/function/10-function.js");
const statusNode = require("@node-red/nodes/core/common/25-status.js");
const definitions = require("../nhd-zones-ui.json");
const { NO_SEND_MARGIN_MS, wait, readEnvDefaults, createWaiter } = require("./wait_helpers");

const template = definitions.find(n => n.type === "subflow");
const DEFAULTS = readEnvDefaults(template);

helper.init(require.resolve("node-red"));

function envList(values) {
  const numTypes = new Set(["ZONE_SLOTS", "DISP_SLOTS", "SRC_SLOTS", "HOLD_MS", "EXPECT_TIMEOUT_MS"]);
  return Object.entries(values).map(([name, value]) => ({
    name,
    type: numTypes.has(name) ? "num" : "str",
    value: String(value),
  }));
}

async function loadZones(settings = {}, nhdState = null, prefix = "nhd") {
  const config = { ...DEFAULTS, ...settings };
  const fbPerEmit = 10 + config.ZONE_SLOTS + config.DISP_SLOTS + config.SRC_SLOTS;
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
      wires: [["route"], ["clear"], ["dispOn"], ["dispOff"], ["feedback"]],
    },
    { id: "route", type: "helper", z: "tab", x: 420, y: 40, wires: [] },
    { id: "clear", type: "helper", z: "tab", x: 420, y: 80, wires: [] },
    { id: "dispOn", type: "helper", z: "tab", x: 420, y: 120, wires: [] },
    { id: "dispOff", type: "helper", z: "tab", x: 420, y: 160, wires: [] },
    { id: "feedback", type: "helper", z: "tab", x: 420, y: 200, wires: [] },
    { id: "watch", type: "status", z: "tab", x: 240, y: 260, scope: ["ui"], wires: [["statusOut"]] },
    { id: "statusOut", type: "helper", z: "tab", x: 420, y: 260, wires: [] },
  ];
  await helper.load([functionNode, statusNode], flow);

  const inNode = helper.getNode("input");
  if (nhdState !== null) {
    inNode.context().global.set(prefix, nhdState);
  }

  const received = {
    route: [],
    clear: [],
    dispOn: [],
    dispOff: [],
    feedback: [],
    byPath: {},
    pages: [],
    status: [],
  };
  const waiter = createWaiter();
  helper.getNode("route").on("input", msg => {
    received.route.push({ input: msg.input, output: Array.isArray(msg.output) ? [...msg.output] : msg.output, stream: msg.stream });
    waiter.notify();
  });
  helper.getNode("clear").on("input", msg => {
    received.clear.push({ output: Array.isArray(msg.output) ? [...msg.output] : msg.output, stream: msg.stream });
    waiter.notify();
  });
  helper.getNode("dispOn").on("input", msg => {
    received.dispOn.push({ output: Array.isArray(msg.output) ? [...msg.output] : msg.output });
    waiter.notify();
  });
  helper.getNode("dispOff").on("input", msg => {
    received.dispOff.push({ output: Array.isArray(msg.output) ? [...msg.output] : msg.output });
    waiter.notify();
  });
  helper.getNode("feedback").on("input", msg => {
    const payload = { ...msg.payload };
    received.feedback.push({ path: msg.path, payload });
    received.byPath[msg.path] = payload;
    if (Object.hasOwn(payload, "page")) {
      received.pages.push({ path: msg.path, page: payload.page });
    }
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
      dispOn: received.dispOn.length,
      dispOff: received.dispOff.length,
      pages: received.pages.length,
    };
  }

  function waitForEmit(since, label, expected = {}) {
    const count = expected.count ?? 1;
    return waiter.waitFor(
      () =>
        received.feedback.length >= since.feedback + count * fbPerEmit &&
        received.status.length >= since.status + count &&
        received.route.length >= since.route + (expected.route ?? 0) &&
        received.clear.length >= since.clear + (expected.clear ?? 0) &&
        received.dispOn.length >= since.dispOn + (expected.dispOn ?? 0) &&
        received.dispOff.length >= since.dispOff + (expected.dispOff ?? 0) &&
        received.pages.length >= since.pages + (expected.pages ?? 0),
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

describe("nhd-zones-ui component subflow", function () {
  this.timeout(10000);
  before(() => helper.startServer());
  after(() => helper.stopServer());
  afterEach(() => helper.unload());

  it("lists All Displays first, excludes all video wall decoders and EXCLUDE_OUTPUTS, and hides empty groups", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-Media", "2": "IN2-Laptop" },
        outputs: {
          "1": "OUT1-LobbyA",
          "2": "OUT2-LobbyB",
          "3": "OUT3-WallTL",
          "4": "OUT4-WallTR",
          "5": "OUT5-Extra",
          "6": "OUT6-ManualExcl",
        },
      },
      groups: {
        WallOnly: ["out3", "out4"],
        Patio: ["out5"],
        Lobby: ["out2", "out1", "out3", "out99"],
        __all__: ["out1"],
      },
      videowalls: {
        Main: {
          scenes: ["Split"],
          active: { type: "scene", name: "Split" },
          lscreens: {},
          outputs: { "3": true },
          lscreenOutputs: { Combined_Full: { "4": true } },
        },
      },
      routes: { video: { out1: "in1", out2: "in1", out5: "null" } },
      displayPower: {},
    };
    const { received, mark, waitForEmit } = await loadZones(
      { ZONE_SLOTS: 4, DISP_SLOTS: 4, SRC_SLOTS: 2, EXCLUDE_OUTPUTS: "6" },
      state
    );
    const before = mark();
    sendRefresh();
    await waitForEmit(before, "initial zones feedback");

    assert.deepEqual(received.byPath.NHD_Z_Z1, { status: 2, text1: "All Displays", text2: "3 displays", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_Z2, { status: 1, text1: "Lobby", text2: "2 displays", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_Z3, { status: 1, text1: "Patio", text2: "1 display", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_Z4, { status: 1, text1: "__all__", text2: "1 display", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_Z_PREV, { status: 2, text1: "", text2: "1/1", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_Z_NEXT, { status: 2, text1: "", text2: "1/1", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_SRC1, { status: 2, text1: "Media", text2: "on 2 of 3 · hold: clear", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_SRC2, { status: 1, text1: "Laptop", text2: "IN2", value: "" });
    assert.deepEqual(received.status.at(-1), { fill: "green", shape: "dot", text: "All Displays | Whole zone | p3" });
  });

  it("sorts numeric sources numerically, formats combined TRX labels, and blanks empty slots", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "10": "IN10-TV", "2": "IN2-PC", "3": "IN3OUT4-BluRay-Lounge" },
        outputs: { "4": "IN3OUT4-BluRay-Lounge" },
      },
      groups: {},
      videowallOutputs: {},
      routes: { video: { out4: "in3" } },
      displayPower: { out4: "on" },
    };
    const { received, mark, waitForEmit } = await loadZones({ ZONE_SLOTS: 2, DISP_SLOTS: 2, SRC_SLOTS: 4 }, state);
    const before = mark();
    sendRefresh();
    await waitForEmit(before, "sorted TRX feedback");

    assert.deepEqual(received.byPath.NHD_Z_SRC1, { status: 1, text1: "PC", text2: "IN2", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_SRC2, { status: 2, text1: "BluRay", text2: "hold: clear", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_SRC3, { status: 1, text1: "TV", text2: "IN10", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_SRC4, { status: 3, text1: "", text2: "", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_D1, { status: 2, text1: "Whole zone", text2: "All Displays", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_D2, { status: 1, text1: "Lounge", text2: "BluRay", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_Z2, { status: 3, text1: "", text2: "", value: "" });
  });

  it("pages zones, displays, and sources with clamping and arrow statuses", async () => {
    const inputs = {};
    const outputs = {};
    for (let i = 1; i <= 5; i++) inputs[String(i)] = "IN" + i + "-S" + i;
    for (let i = 1; i <= 5; i++) outputs[String(i)] = "OUT" + i + "-D" + i;
    const state = {
      online: true,
      endpoints: { inputs, outputs },
      groups: { A: ["out1"], B: ["out2"], C: ["out3"], D: ["out4"] },
      videowallOutputs: {},
      routes: { video: {} },
    };
    const { received, mark, waitForEmit } = await loadZones({ ZONE_SLOTS: 2, DISP_SLOTS: 2, SRC_SLOTS: 2 }, state);

    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial paged feedback");
    assert.equal(received.byPath.NHD_Z_Z_PREV.status, 2);
    assert.equal(received.byPath.NHD_Z_Z_NEXT.status, 1);
    assert.equal(received.byPath.NHD_Z_Z_NEXT.text2, "1/3");
    assert.equal(received.byPath.NHD_Z_D_NEXT.text2, "1/3");
    assert.equal(received.byPath.NHD_Z_SRC_NEXT.text2, "1/3");

    before = mark();
    sendPanel("NHD_Z_Z_NEXT", "Push");
    sendPanel("NHD_Z_D_NEXT", "Push");
    sendPanel("NHD_Z_SRC_NEXT", "Push");
    await waitForEmit(before, "page 2 feedback", { count: 3 });
    assert.equal(received.byPath.NHD_Z_Z1.text1, "B");
    assert.equal(received.byPath.NHD_Z_Z2.text1, "C");
    assert.equal(received.byPath.NHD_Z_D1.text1, "D2");
    assert.equal(received.byPath.NHD_Z_D2.text1, "D3");
    assert.equal(received.byPath.NHD_Z_SRC1.text2, "IN3");
    assert.equal(received.byPath.NHD_Z_SRC2.text2, "IN4");

    before = mark();
    sendPanel("NHD_Z_Z_NEXT", "Push");
    sendPanel("NHD_Z_Z_NEXT", "Push");
    sendPanel("NHD_Z_SRC_NEXT", "Push");
    sendPanel("NHD_Z_SRC_NEXT", "Push");
    await waitForEmit(before, "clamped last pages", { count: 4 });
    assert.equal(received.byPath.NHD_Z_Z1.text1, "D");
    assert.equal(received.byPath.NHD_Z_Z2.status, 3);
    assert.equal(received.byPath.NHD_Z_Z_NEXT.status, 2);
    assert.equal(received.byPath.NHD_Z_SRC1.text2, "IN5");
    assert.equal(received.byPath.NHD_Z_SRC2.status, 3);

    before = mark();
    sendPanel("NHD_Z_Z_PREV", "Push");
    sendPanel("NHD_Z_D_PREV", "Push");
    sendPanel("NHD_Z_SRC_PREV", "Push");
    await waitForEmit(before, "paged back", { count: 3 });
    assert.equal(received.byPath.NHD_Z_Z_PREV.text2, "2/3");
    assert.equal(received.byPath.NHD_Z_D_PREV.text2, "1/3");
    assert.equal(received.byPath.NHD_Z_SRC_PREV.text2, "2/3");
  });

  it("taps a zone to select it and holds a zone for HOLD_MS to open P9", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-PC" },
        outputs: { "1": "OUT1-A", "2": "OUT2-B", "3": "OUT3-C" },
      },
      groups: { Lobby: ["out2", "out1"] },
      videowallOutputs: {},
      routes: { video: { out1: "in1" } },
    };
    const { received, config, mark, waitForEmit } = await loadZones({ HOLD_MS: 80, DISPLAYS_PAGE: "P9" }, state);

    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial feedback");

    // Tap Lobby -> selects Lobby, stays on p3, no page property
    before = mark();
    sendPanel("NHD_Z_Z2", "Push");
    await wait(20);
    sendPanel("NHD_Z_Z2", "Release");
    await waitForEmit(before, "Lobby tap feedback");
    assert.equal(received.byPath.NHD_Z_Z2.status, 2);
    assert.equal(received.pages.length, 0);
    assert.equal(received.status.at(-1).text, "Lobby | Whole zone | p3");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.equal(received.pages.length, 0);

    // Hold Lobby -> opens P9 with Whole zone first, then out2, out1 in sequence order
    before = mark();
    sendPanel("NHD_Z_Z2", "Push");
    await waitForEmit(before, "Lobby hold opens P9", { pages: 1 });
    assert.deepEqual(received.pages, [{ path: "NHD_Z_Z2", page: "P9" }]);
    assert.equal(received.byPath.NHD_Z_D1.text1, "Whole zone");
    assert.equal(received.byPath.NHD_Z_D2.text1, "B");
    assert.equal(received.byPath.NHD_Z_D3.text1, "A");
    assert.equal(received.status.at(-1).text, "Lobby | Whole zone | p9");

    // Release after hold sends nothing more
    sendPanel("NHD_Z_Z2", "Release");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.equal(received.pages.length, 1);
  });

  it("routes on source tap with array for multi-display zone and number for single display", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-PC", "2": "IN2-Cam" },
        outputs: { "1": "OUT1-A", "2": "OUT2-B", "3": "OUT3-C" },
      },
      groups: { Lobby: ["out1", "out2"], Patio: ["out3"] },
      videowallOutputs: {},
      routes: { video: { out1: "null", out2: "null", out3: "null" } },
    };
    const { received, mark, waitForEmit } = await loadZones({ HOLD_MS: 80 }, state);
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial");

    // Select Lobby (2 displays, Z2) and tap IN2
    before = mark();
    sendPanel("NHD_Z_Z2", "Push");
    sendPanel("NHD_Z_Z2", "Release");
    await waitForEmit(before, "select Lobby");
    before = mark();
    sendPanel("NHD_Z_SRC2", "Push");
    await wait(15);
    sendPanel("NHD_Z_SRC2", "Release");
    await waitForEmit(before, "route Lobby -> IN2", { route: 1 });
    assert.deepEqual(received.route[0], { input: 2, output: [1, 2], stream: "all" });
    assert.deepEqual(received.byPath.NHD_Z_SRC2, { status: 2, text1: "Cam", text2: "on 2 of 2 · hold: clear", value: "" });

    // Select Patio (1 display) and tap IN1
    before = mark();
    sendPanel("NHD_Z_Z3", "Push");
    sendPanel("NHD_Z_Z3", "Release");
    await waitForEmit(before, "select Patio");
    before = mark();
    sendPanel("NHD_Z_SRC1", "Push");
    await wait(15);
    sendPanel("NHD_Z_SRC1", "Release");
    await waitForEmit(before, "route Patio -> IN1", { route: 1 });
    assert.deepEqual(received.route[1], { input: 1, output: 3, stream: "all" });
    assert.deepEqual(received.byPath.NHD_Z_SRC1, { status: 2, text1: "PC", text2: "hold: clear", value: "" });
  });

  it("holds a lit source to clear only matching displays in the active target, never routing on release", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-PC", "2": "IN2-Cam" },
        outputs: { "1": "OUT1-A", "2": "OUT2-B", "3": "OUT3-C" },
      },
      groups: { Lobby: ["out1", "out2", "out3"] },
      videowallOutputs: {},
      routes: { video: { out1: "in1", out2: "in2", out3: "in1" } },
    };
    const { received, config, mark, waitForEmit } = await loadZones({ HOLD_MS: 80 }, state);
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial");

    before = mark();
    sendPanel("NHD_Z_Z2", "Push");
    sendPanel("NHD_Z_Z2", "Release");
    await waitForEmit(before, "select Lobby");
    assert.equal(received.byPath.NHD_Z_SRC1.text2, "on 2 of 3 · hold: clear");

    // Hold lit IN1 -> clears [1, 3] only, leaves out2 on IN2
    before = mark();
    sendPanel("NHD_Z_SRC1", "Push");
    await waitForEmit(before, "hold clears IN1 displays", { clear: 1 });
    assert.deepEqual(received.clear, [{ output: [1, 3], stream: "all" }]);
    assert.equal(received.byPath.NHD_Z_SRC1.status, 1);
    assert.equal(received.byPath.NHD_Z_SRC2.text2, "on 1 of 3 · hold: clear");

    sendPanel("NHD_Z_SRC1", "Release");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.equal(received.route.length, 0);
  });

  it("does nothing when holding an unlit source", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-PC", "2": "IN2-Cam" },
        outputs: { "1": "OUT1-A" },
      },
      groups: {},
      videowallOutputs: {},
      routes: { video: { out1: "in1" } },
    };
    const { received, config, mark, waitForEmit } = await loadZones({ HOLD_MS: 70 }, state);
    const before = mark();
    sendRefresh();
    await waitForEmit(before, "initial");

    sendPanel("NHD_Z_SRC2", "Push");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_Z_SRC2", "Release");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, []);
    assert.deepEqual(received.route, []);
  });

  it("cancels a source hold when route or target changes before HOLD_MS", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-PC" },
        outputs: { "1": "OUT1-A", "2": "OUT2-B" },
      },
      groups: { Lobby: ["out1"], Patio: ["out2"] },
      videowallOutputs: {},
      routes: { video: { out1: "in1", out2: "null" } },
    };
    const { received, globalCtx, config, mark, waitForEmit } = await loadZones({ HOLD_MS: 120 }, state);
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial");

    // Select Lobby and start holding lit SRC1
    before = mark();
    sendPanel("NHD_Z_Z2", "Push");
    sendPanel("NHD_Z_Z2", "Release");
    await waitForEmit(before, "select Lobby");

    sendPanel("NHD_Z_SRC1", "Push");
    before = mark();
    sendRefresh("sync");
    await waitForEmit(before, "barrier before mutating global state");

    // External refresh unroutes out1 before hold expires
    globalCtx.set("nhd", { ...state, routes: { video: { out1: "null", out2: "null" } } });
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "route changed refresh");

    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    sendPanel("NHD_Z_SRC1", "Release");
    await wait(NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, []);
    assert.deepEqual(received.route, []);
  });

  it("handles P9 display selection, Display On/Off vs Zone On/Off, and Back reset", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-PC", "2": "IN2-Cam" },
        outputs: { "1": "OUT1-A", "2": "OUT2-B" },
      },
      groups: { Lobby: ["out1", "out2"] },
      videowallOutputs: {},
      routes: { video: { out1: "in1", out2: "in2" } },
      displayPower: { out1: "on", out2: "standby" },
    };
    const { received, mark, waitForEmit } = await loadZones({ HOLD_MS: 60 }, state);
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial");

    // Hold Lobby to open P9
    before = mark();
    sendPanel("NHD_Z_Z2", "Push");
    await waitForEmit(before, "open P9", { pages: 1 });
    sendPanel("NHD_Z_Z2", "Release");
    assert.deepEqual(received.byPath.NHD_Z_DISP_ON, { status: 1, text1: "Display On", text2: "on 1 of 2", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_DISP_OFF, { status: 1, text1: "Display Off", text2: "off 1 of 2", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_ZONE_ON, { status: 1, text1: "Zone On", text2: "on 1 of 2", value: "" });

    // Select single display OUT2 (_D3)
    before = mark();
    sendPanel("NHD_Z_D3", "Push");
    await waitForEmit(before, "select OUT2");
    assert.equal(received.byPath.NHD_Z_D3.status, 2);
    assert.deepEqual(received.byPath.NHD_Z_DISP_ON, { status: 1, text1: "Display On", text2: "", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_DISP_OFF, { status: 2, text1: "Display Off", text2: "Off", value: "" });
    assert.equal(received.status.at(-1).text, "Lobby | OUT2 | p9");

    // Display On sends ONLY to OUT2
    before = mark();
    sendPanel("NHD_Z_DISP_ON", "Push");
    await waitForEmit(before, "Display On OUT2", { dispOn: 1 });
    assert.deepEqual(received.dispOn, [{ output: 2 }]);
    assert.deepEqual(received.byPath.NHD_Z_DISP_ON, { status: 2, text1: "Display On", text2: "On", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_ZONE_ON, { status: 2, text1: "Zone On", text2: "All on", value: "" });

    // Zone Off sends to BOTH displays in Lobby even while OUT2 is selected
    before = mark();
    sendPanel("NHD_Z_ZONE_OFF", "Push");
    await waitForEmit(before, "Zone Off Lobby", { dispOff: 1 });
    assert.deepEqual(received.dispOff, [{ output: [1, 2] }]);
    assert.deepEqual(received.byPath.NHD_Z_ZONE_OFF, { status: 2, text1: "Zone Off", text2: "All off", value: "" });

    // Back resets target to Whole zone on P3 without emitting page
    const pagesBefore = received.pages.length;
    before = mark();
    sendPanel("NHD_Z_BACK", "Push");
    await waitForEmit(before, "Back to P3");
    assert.equal(received.pages.length, pagesBefore);
    assert.equal(received.status.at(-1).text, "Lobby | Whole zone | p3");
    assert.equal(received.byPath.NHD_Z_D1.status, 2);
  });

  it("reconciles pending route and power on refresh and reverts on EXPECT_TIMEOUT_MS", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-PC" },
        outputs: { "1": "OUT1-A" },
      },
      groups: {},
      videowallOutputs: {},
      routes: { video: { out1: "null" } },
      displayPower: { out1: "standby" },
    };
    const { received, globalCtx, mark, waitForEmit } = await loadZones(
      { HOLD_MS: 60, EXPECT_TIMEOUT_MS: 120 },
      state
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial");

    // Tap SRC1 -> pending in1, then timeout reverts to unlit
    before = mark();
    sendPanel("NHD_Z_SRC1", "Push");
    await wait(10);
    sendPanel("NHD_Z_SRC1", "Release");
    await waitForEmit(before, "optimistic route", { route: 1 });
    assert.equal(received.byPath.NHD_Z_SRC1.status, 2);

    before = mark();
    await waitForEmit(before, "route timeout revert");
    assert.equal(received.byPath.NHD_Z_SRC1.status, 1);

    // Display On -> pending on, then confirmed by refresh stays on past timeout
    before = mark();
    sendPanel("NHD_Z_DISP_ON", "Push");
    await waitForEmit(before, "optimistic display on", { dispOn: 1 });
    assert.equal(received.byPath.NHD_Z_DISP_ON.status, 2);
    globalCtx.set("nhd", { ...state, displayPower: { out1: "on" } });
    before = mark();
    sendRefresh("nhd.displayPower");
    await waitForEmit(before, "confirmed display on");
    await wait(120 + NO_SEND_MARGIN_MS);
    assert.equal(received.byPath.NHD_Z_DISP_ON.status, 2);
  });

  it("drops status 2 highlights and shows Offline when device is offline", async () => {
    const state = {
      online: false,
      endpoints: {
        inputs: { "1": "IN1-PC" },
        outputs: { "1": "OUT1-A", "2": "OUT2-B" },
      },
      groups: { Lobby: ["out1", "out2"] },
      videowallOutputs: {},
      routes: { video: { out1: "in1" } },
      displayPower: { out1: "on" },
    };
    const { received, mark, waitForEmit } = await loadZones({}, state);
    const before = mark();
    sendRefresh();
    await waitForEmit(before, "offline feedback");

    assert.equal(received.byPath.NHD_Z_Z1.status, 1);
    assert.equal(received.byPath.NHD_Z_Z1.text2, "Offline");
    assert.equal(received.byPath.NHD_Z_D1.status, 1);
    assert.equal(received.byPath.NHD_Z_D2.text2, "Offline");
    assert.equal(received.byPath.NHD_Z_SRC1.status, 1);
    assert.equal(received.byPath.NHD_Z_SRC1.text2, "Offline");
    assert.equal(received.byPath.NHD_Z_DISP_ON.status, 1);
    assert.equal(received.byPath.NHD_Z_DISP_ON.text2, "Offline");
    assert.equal(received.status.at(-1).fill, "red");
  });

  it("falls back to All Displays and Whole zone when selected zone or display disappears", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-PC" },
        outputs: { "1": "OUT1-A", "2": "OUT2-B" },
      },
      groups: { Lobby: ["out1", "out2"] },
      videowallOutputs: {},
      routes: { video: {} },
    };
    const { received, globalCtx, mark, waitForEmit } = await loadZones({ HOLD_MS: 60 }, state);
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "initial");

    before = mark();
    sendPanel("NHD_Z_Z2", "Push");
    await waitForEmit(before, "open Lobby P9", { pages: 1 });
    sendPanel("NHD_Z_Z2", "Release");

    before = mark();
    sendPanel("NHD_Z_D3", "Push");
    await waitForEmit(before, "select OUT2");

    // Lobby removed on refresh -> falls back to All Displays / Whole zone
    globalCtx.set("nhd", { ...state, groups: {} });
    before = mark();
    sendRefresh("nhd.groups");
    await waitForEmit(before, "fallback feedback");
    assert.equal(received.byPath.NHD_Z_Z1.status, 2);
    assert.equal(received.byPath.NHD_Z_D1.status, 2);
    assert.match(received.status.at(-1).text, /^All Displays \| Whole zone \|/);
  });

  it("treats foreign prefixes and out-of-range slots as refreshes and cancels timers on finalize", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-PC" },
        outputs: { "1": "OUT1-A" },
      },
      groups: {},
      videowallOutputs: {},
      routes: { video: { out1: "in1" } },
    };
    const { received, config, mark, waitForEmit } = await loadZones({ HOLD_MS: 80, EXPECT_TIMEOUT_MS: 120 }, state);
    let before = mark();
    sendPanel("OTHER_Z1", "Push");
    await waitForEmit(before, "foreign prefix refresh");
    before = mark();
    sendPanel("NHD_Z_Z9", "Push");
    await waitForEmit(before, "out-of-range slot refresh");
    before = mark();
    sendPanel("NHD_Z_BACK", "Release");
    sendPanel("NHD_Z_DISP_ON", "Release");
    sendPanel("NHD_Z_Z_NEXT", "Release");
    await wait(NO_SEND_MARGIN_MS);
    assert.equal(received.feedback.length, before.feedback);

    // Start a hold timer and unload immediately — nothing should emit
    sendPanel("NHD_Z_SRC1", "Push");
    sendPanel("NHD_Z_Z1", "Push");
    await helper.unload();
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, []);
    assert.deepEqual(received.pages, []);
  });

  it("suppresses zones, routing, clearing, and power until wall membership arrives from vw get", async () => {
    const beforeVwGet = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-Media" },
        outputs: { "1": "OUT1-Lobby", "2": "OUT2-Wall" },
      },
      groups: { Lobby: ["out1", "out2"] },
      routes: { video: { out1: "in1", out2: "in1" } },
      displayPower: { out1: "on", out2: "on" },
    };
    const { received, globalCtx, config, mark, waitForEmit } = await loadZones({ HOLD_MS: 60 }, beforeVwGet);
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "pre-vw-get loading feedback");

    assert.deepEqual(received.byPath.NHD_Z_Z1, { status: 2, text1: "All Displays", text2: "Loading...", value: "" });
    assert.equal(received.byPath.NHD_Z_Z2.status, 3);
    assert.equal(received.byPath.NHD_Z_D2.status, 3);
    assert.equal(received.byPath.NHD_Z_SRC1.status, 1);
    assert.equal(received.byPath.NHD_Z_SRC1.text2, "IN1");
    assert.equal(received.byPath.NHD_Z_DISP_ON.text2, "Loading...");
    assert.equal(received.status.at(-1).fill, "yellow");

    // Tap/hold source, hold zone, and press power -> nothing emitted before vw get
    sendPanel("NHD_Z_SRC1", "Push");
    await wait(10);
    sendPanel("NHD_Z_SRC1", "Release");
    sendPanel("NHD_Z_SRC1", "Push");
    sendPanel("NHD_Z_Z1", "Push");
    sendPanel("NHD_Z_DISP_ON", "Push");
    sendPanel("NHD_Z_ZONE_OFF", "Push");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.route, []);
    assert.deepEqual(received.clear, []);
    assert.deepEqual(received.dispOn, []);
    assert.deepEqual(received.dispOff, []);
    assert.deepEqual(received.pages, []);

    // Once vw get completes with OUT2 on a wall, only OUT1 is visible and routed
    globalCtx.set("nhd", { ...beforeVwGet, videowallOutputs: { "2": true } });
    before = mark();
    sendRefresh("nhd.videowallOutputs");
    await waitForEmit(before, "post-vw-get zones feedback");
    assert.deepEqual(received.byPath.NHD_Z_Z1, { status: 2, text1: "All Displays", text2: "1 display", value: "" });
    assert.deepEqual(received.byPath.NHD_Z_Z2, { status: 1, text1: "Lobby", text2: "1 display", value: "" });
    assert.equal(received.status.at(-1).fill, "green");

    before = mark();
    sendPanel("NHD_Z_SRC1", "Push");
    await wait(10);
    sendPanel("NHD_Z_SRC1", "Release");
    await waitForEmit(before, "route OUT1 only after vw get", { route: 1 });
    assert.deepEqual(received.route, [{ input: 1, output: 1, stream: "all" }]);
  });

  it("displays raw unknown source aliases on P9 and does not let them confirm a pending clear", async () => {
    const state = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-Media" },
        outputs: { "1": "OUT1-Lobby" },
      },
      groups: { Lobby: ["out1"] },
      videowallOutputs: {},
      routes: { video: { out1: "GuestLaptop" } },
    };
    const { received, globalCtx, mark, waitForEmit } = await loadZones(
      { HOLD_MS: 60, EXPECT_TIMEOUT_MS: 200 },
      state
    );
    let before = mark();
    sendRefresh();
    await waitForEmit(before, "raw alias feedback");
    assert.deepEqual(received.byPath.NHD_Z_D2, { status: 1, text1: "Lobby", text2: "GuestLaptop", value: "" });
    assert.equal(received.byPath.NHD_Z_SRC1.status, 1);

    // Tap SRC1 -> pending in1; then hold SRC1 -> pending clear (null)
    before = mark();
    sendPanel("NHD_Z_SRC1", "Push");
    await wait(10);
    sendPanel("NHD_Z_SRC1", "Release");
    await waitForEmit(before, "pending route in1", { route: 1 });
    assert.equal(received.byPath.NHD_Z_D2.text2, "Media");

    before = mark();
    sendPanel("NHD_Z_SRC1", "Push");
    await waitForEmit(before, "pending clear", { clear: 1 });
    sendPanel("NHD_Z_SRC1", "Release");
    assert.equal(received.byPath.NHD_Z_D2.text2, "Unrouted");

    // Refresh reporting unknown alias "GuestLaptop" must NOT confirm pending clear
    globalCtx.set("nhd", state);
    before = mark();
    sendRefresh("nhd.routes");
    await waitForEmit(before, "refresh with raw alias while clear pending");
    assert.equal(received.byPath.NHD_Z_D2.text2, "Unrouted");

    // After timeout, reverts to raw alias "GuestLaptop"
    before = mark();
    await waitForEmit(before, "clear timeout reverts to raw alias");
    assert.equal(received.byPath.NHD_Z_D2.text2, "GuestLaptop");
  });
});
