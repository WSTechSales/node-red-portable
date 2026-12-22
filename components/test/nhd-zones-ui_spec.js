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

  function world() {
    return {
      online: true,
      endpoints: {
        inputs: { 1: "IN1-Media", 2: "IN2-Laptop", 10: "IN10OUT5-Cam-Den" },
        outputs: { 1: "OUT1-A", 2: "OUT2-B", 3: "OUT3-Wall", 4: "OUT4-Other", 5: "IN10OUT5-Cam-Den" },
      },
      groups: { Lobby: ["out2", "out1", "out3", "out2", "out99"], Patio: ["out5"], Wall: ["out3", "out4"] },
      videowalls: { Main: { outputs: { 3: true }, lscreenOutputs: { Full: { 4: true } } } },
      routes: { video: { out1: "in1", out2: "in2", out5: "in1" } },
      displayPower: { out1: "on", out2: "standby" },
    };
  }

  async function panel(settings = {}, initial = world()) {
    const ui = await loadZones({ HOLD_MS: 80, ...settings }, initial);
    const { received, mark, waitForEmit, globalCtx } = ui;
    const key = suffix => ui.config.PATH_PREFIX + "_" + suffix;
    const push = suffix => sendPanel(key(suffix));
    const release = suffix => sendPanel(key(suffix), "Release");
    const tile = suffix => received.byPath[key(suffix)];
    async function refresh(next) {
      if (next) globalCtx.set("nhd", next);
      const before = mark();
      sendRefresh();
      await waitForEmit(before, "refresh");
    }
    async function press(suffix, expected = {}) {
      const before = mark();
      push(suffix);
      await waitForEmit(before, suffix, expected);
    }
    async function tap(suffix, route = true) {
      const before = mark();
      push(suffix);
      release(suffix);
      if (route) await waitForEmit(before, suffix + " tap", { route: 1 });
      else await refresh();
    }
    async function hold(suffix) {
      await press(suffix, suffix.startsWith("Z") ? { pages: 1 } : { clear: 1 });
      release(suffix);
    }
    await refresh();
    return { ...ui, push, release, tile, refresh, press, tap, hold };
  }

  it("draws numeric inputs, filtered Console groups and TRX labels without an initial selection", async () => {
    const { tile } = await panel({ SRC_SLOTS: 4, DISP_SLOTS: 4 });
    assert.deepEqual(tile("SRC3"), { status: 1, text1: "Cam", text2: "IN10", value: "" });
    assert.deepEqual(tile("SRC4"), { status: 3, text1: "", text2: "", value: "" });
    assert.deepEqual(tile("Z1"), { status: 1, text1: "All Displays", text2: "Mixed · on 3 of 3", value: "" });
    assert.equal(tile("Z2").text1, "Lobby");
    assert.equal(tile("Z3").text2, "Media · on 1 of 1");
    assert.equal(tile("Z4").status, 3);
    assert.deepEqual(tile("D4"), { status: 1, text1: "Den", text2: "Media", value: "" });
    assert.equal(tile("SRC1").status, 1);
  });

  it("selects on input Push alone, changes selection and never routes or clears from a source", async () => {
    const { press, release, received, tile, config } = await panel();
    await press("SRC1");
    assert.equal(tile("SRC1").status, 2);
    assert.equal(tile("Z1").text2, "Mixed · on 2 of 3");
    assert.equal(tile("Z2").status, 2);
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    release("SRC1");
    await press("SRC2");
    assert.equal(tile("SRC1").status, 1);
    assert.equal(tile("SRC2").status, 2);
    assert.equal(tile("Z3").status, 1);
    assert.equal(tile("Z3").text2, "Media · on 0 of 1");
    assert.deepEqual(received.route, []);
    assert.deepEqual(received.clear, []);
  });

  it("routes each tapped zone in Console order with the same input, including already lit outputs", async () => {
    const { press, tap, received, tile } = await panel();
    await press("SRC2");
    await tap("Z2");
    assert.deepEqual(tile("Z2"), { status: 2, text1: "Lobby", text2: "Laptop · on 2 of 2", value: "" });
    await tap("Z3");
    assert.deepEqual(received.route, [
      { input: 2, output: [2, 1], stream: "all" }, { input: 2, output: 5, stream: "all" },
    ]);
    assert.equal(tile("SRC2").status, 2);
    assert.equal(tile("Z1").text2, "Laptop · on 3 of 3");
  });

  it("ignores unselected taps and clears selection on zone hold, Back, and other local exits", async () => {
    const { tile, tap, hold, press, received } = await panel();
    await tap("Z2", false);
    assert.equal(tile("Z2").status, 1);
    await press("SRC1");
    await hold("Z2");
    assert.equal(tile("SRC1").status, 1);
    assert.equal(tile("D1").text1, "Whole zone");
    assert.equal(tile("D2").text1, "B");
    await tap("D2", false);
    await press("SRC2");
    await press("BACK");
    await tap("Z1", false);
    await press("SRC1");
    await press("BACK");
    await tap("Z3", false);
    assert.deepEqual(received.route, []);
    assert.deepEqual(received.pages, [{ path: "NHD_Z_Z2", page: "P9" }]);
  });

  it("routes P9 displays and Whole zone, lighting matching displays and counting partial matches", async () => {
    const { hold, press, tap, received, tile } = await panel();
    await hold("Z2");
    await press("SRC1");
    assert.equal(tile("D1").text2, "Mixed · on 1 of 2");
    assert.equal(tile("D2").status, 1);
    assert.equal(tile("D3").status, 2);
    await tap("D2");
    assert.deepEqual(tile("D2"), { status: 2, text1: "B", text2: "Media", value: "" });
    await tap("D3");
    await press("SRC3");
    await tap("D1");
    assert.deepEqual(received.route.map(m => [m.input, m.output]), [[1, 2], [1, 1], [10, [2, 1]]]);
    assert.equal(tile("D1").text2, "Cam · on 2 of 2");
  });

  it("clears one display without selection and clears the whole mixed zone regardless of selection", async () => {
    const { hold, press, received, tile, refresh } = await panel();
    await hold("Z2");
    await hold("D2");
    assert.equal(tile("D2").text2, "Unrouted");
    await press("SRC2");
    await hold("D1");
    await refresh();
    assert.deepEqual(received.clear, [{ output: 2, stream: "all" }, { output: [2, 1], stream: "all" }]);
    assert.deepEqual(received.route, []);
    assert.equal(tile("SRC2").status, 2);
    assert.equal(tile("D3").text2, "Unrouted");
  });

  it("keeps display power scoped to the last P9 action and zone power scoped to the group", async () => {
    const { hold, tap, press, tile, received } = await panel();
    await hold("Z2");
    await press("SRC1");
    await tap("D2");
    await press("DISP_ON", { dispOn: 1 });
    assert.equal(tile("DISP_ON").status, 2);
    assert.equal(tile("DISP_ON").text2, "B · On");
    assert.equal(tile("ZONE_ON").text2, "Lobby · All on");
    await press("ZONE_OFF", { dispOff: 1 });
    assert.equal(tile("ZONE_OFF").text2, "Lobby · All off");
    await hold("D3");
    await press("DISP_OFF", { dispOff: 1 });
    assert.deepEqual(received.dispOn, [{ output: 2 }]);
    assert.deepEqual(received.dispOff, [{ output: [2, 1] }, { output: 1 }]);
  });

  it("keeps selection across output pages and restores it when its input page is visible again", async () => {
    const { press, tap, tile, received, hold } = await panel({ ZONE_SLOTS: 2, SRC_SLOTS: 2, DISP_SLOTS: 2 });
    await press("SRC2");
    await press("Z_NEXT");
    assert.deepEqual(tile("Z_NEXT"), { status: 2, text1: "", text2: "2/2", value: "" });
    await tap("Z1");
    await press("SRC_NEXT");
    await tap("Z1", false);
    assert.equal(tile("Z1").status, 1);
    await press("SRC_PREV");
    assert.equal(tile("SRC2").status, 2);
    await press("Z_PREV");
    await hold("Z2");
    await press("SRC2");
    await press("D_NEXT");
    await tap("D1");
    assert.deepEqual(received.route.map(m => m.output), [5, 1]);
  });

  it("cancels overlapping Whole zone holds on a route and pending displays on a source switch or Back", async () => {
    const { hold, push, press, tap, received, config } = await panel();
    await hold("Z2");
    await press("SRC1");
    push("D1");
    await tap("D2");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    push("D2");
    await press("SRC2");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    push("D3");
    await press("BACK");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, []);
    assert.equal(received.route.length, 1);
  });

  it("keeps a display hold alive when the device confirms the source already drawn", async () => {
    const { hold, press, tap, push, refresh, mark, waitForEmit, received } = await panel({ HOLD_MS: 150 });
    await hold("Z2");
    await press("SRC1");
    await tap("D2");
    push("D2");
    await refresh();
    await refresh({ ...world(), routes: { video: { out1: "in1", out2: "in1" } } });
    await waitForEmit(mark(), "held display after confirmation", { clear: 1 });
    assert.deepEqual(received.clear, [{ output: 2, stream: "all" }]);
  });

  it("ignores a silent route change under a pending highlight while holding a display", async () => {
    const { hold, press, tap, push, refresh, globalCtx, received, config } = await panel();
    await hold("Z2");
    await press("SRC1");
    await tap("D2");
    push("D2");
    await refresh();
    globalCtx.set("nhd", { ...world(), routes: { video: { out2: "in10" } } });
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, []);
  });

  it("drops a display hold on paging and only lets the first held zone open P9", async () => {
    const { push, press, hold, refresh, received, config } = await panel({ DISP_SLOTS: 2 });
    push("Z2");
    push("Z3");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.pages, [{ path: "NHD_Z_Z2", page: "P9" }]);
    push("D2");
    await press("D_NEXT");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    await refresh();
    assert.deepEqual(received.clear, []);
    await hold("D1");
    assert.deepEqual(received.clear, [{ output: 1, stream: "all" }]);
  });

  it("redraws changed input and zone slots without selecting or routing their replacements", async () => {
    const { globalCtx, tap, press, push, refresh, received, tile } = await panel();
    const next = world();
    delete next.endpoints.inputs[1];
    globalCtx.set("nhd", next);
    await press("SRC1");
    assert.equal(tile("SRC1").text1, "Laptop");
    assert.equal(tile("SRC1").status, 1);
    await press("SRC1");
    next.groups.Alpha = ["out5"];
    globalCtx.set("nhd", next);
    await tap("Z2", false);
    push("Z3");
    await refresh();
    next.groups.Lobby = ["out5"];
    globalCtx.set("nhd", next);
    sendPanel("NHD_Z_Z3", "Release");
    await refresh();
    assert.deepEqual(received.route, []);
  });

  it("rejects silent P9 reorder, stale power and holds across removal of a zone", async () => {
    const { globalCtx, hold, push, refresh, received, config } = await panel();
    await hold("Z2");
    const next = world();
    next.groups.Lobby = ["out1", "out2"];
    globalCtx.set("nhd", next);
    push("D2");
    await refresh();
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    push("D1");
    await refresh();
    next.groups = {};
    globalCtx.set("nhd", next);
    push("ZONE_OFF");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    assert.deepEqual(received.clear, []);
    assert.deepEqual(received.dispOff, []);
  });

  it("reverts unconfirmed routes and preserves confirmed power at timeout", async () => {
    const { hold, tap, press, mark, waitForEmit, refresh, tile, config } = await panel({ EXPECT_TIMEOUT_MS: 160 });
    await hold("Z2");
    await press("SRC1");
    await tap("D2");
    assert.equal(tile("D2").text2, "Media");
    await waitForEmit(mark(), "route timeout");
    assert.equal(tile("D2").text2, "Laptop");
    await press("DISP_ON", { dispOn: 1 });
    await refresh({ ...world(), displayPower: { out2: "on" } });
    await wait(config.EXPECT_TIMEOUT_MS + NO_SEND_MARGIN_MS);
    assert.equal(tile("DISP_ON").status, 2);
  });

  it("keeps an unknown source alias distinct from an acknowledged clear", async () => {
    const next = world();
    next.routes.video.out2 = "GuestLaptop";
    const { hold, tile, refresh, waitForEmit, mark } = await panel({ EXPECT_TIMEOUT_MS: 160 }, next);
    await hold("Z2");
    assert.equal(tile("D2").text2, "GuestLaptop");
    await hold("D2");
    await refresh();
    assert.equal(tile("D2").text2, "Unrouted");
    await waitForEmit(mark(), "clear timeout");
    assert.equal(tile("D2").text2, "GuestLaptop");
  });

  it("blocks actions before vw get and offline, then routes only eligible outputs", async () => {
    const next = world();
    delete next.videowalls;
    const { tile, push, press, tap, refresh, received, config } = await panel({ EXCLUDE_OUTPUTS: "5" }, next);
    assert.equal(tile("Z1").text2, "Loading...");
    assert.equal(tile("Z2").status, 3);
    push("SRC1");
    push("Z1");
    await wait(config.HOLD_MS + NO_SEND_MARGIN_MS);
    next.videowallOutputs = { 3: true, 4: true };
    await refresh({ ...next, online: false });
    assert.equal(tile("Z1").text2, "Offline");
    assert.equal(tile("SRC1").status, 1);
    await tap("Z1", false);
    await refresh(next);
    await press("SRC2");
    await tap("Z1");
    assert.deepEqual(received.route, [{ input: 2, output: [1, 2], stream: "all" }]);
    assert.deepEqual(received.pages, []);
  });
});
