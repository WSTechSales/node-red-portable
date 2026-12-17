"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const helper = require("node-red-node-test-helper");
const standinNode = require("../standin.js");

helper.init(require.resolve("node-red"));

function loadFlow(flow) {
  return new Promise((resolve) => {
    helper.load(standinNode, flow, resolve);
  });
}

function waitMs(ms = 30) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendFeedback(fbNode, msg) {
  return new Promise((resolve) => {
    const origStatus = fbNode.status.bind(fbNode);
    fbNode.status = function (statusObj) {
      fbNode.status = origStatus;
      origStatus(statusObj);
      resolve(statusObj);
    };
    fbNode.receive(msg);
  });
}

describe("node-red-panel-standin", function () {
  let tempDirs = [];

  before(function (done) {
    standinNode._test.reset();
    helper.startServer(done);
  });

  after(function (done) {
    helper.stopServer(done);
  });

  afterEach(async function () {
    await helper.unload();
    standinNode._test.reset();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("routes push_release Push to output 1 and Release to output 2", async function () {
    const flow = [
      {
        id: "cmd1",
        type: "ui command",
        name: "Power",
        tpId: "1",
        path: "BTN1",
        buttonType: "Button",
        eventType: "push_release",
        outputs: 2,
        wires: [["out1"], ["out2"]],
      },
      { id: "out1", type: "helper" },
      { id: "out2", type: "helper" },
    ];

    await loadFlow(flow);
    const out1 = helper.getNode("out1");
    const out2 = helper.getNode("out2");

    const out1Msgs = [];
    const out2Msgs = [];
    out1.on("input", (msg) => out1Msgs.push(msg));
    out2.on("input", (msg) => out2Msgs.push(msg));

    const pushRes = await helper
      .request()
      .post("/panel-standin/event")
      .send({ tpId: "1", path: "BTN1", event: "Push" })
      .expect(200);
    assert.deepStrictEqual(pushRes.body, { delivered: 1 });

    await waitMs();
    assert.strictEqual(out1Msgs.length, 1);
    assert.strictEqual(out2Msgs.length, 0);
    assert.strictEqual(out1Msgs[0].websocket.originalData.event, "Push");
    assert.strictEqual(out1Msgs[0].topic, "1");
    assert.strictEqual(out1Msgs[0].path, "BTN1");
    assert.strictEqual(out1Msgs[0].buttonType, "Button");
    assert.strictEqual(out1Msgs[0]._standin, true);
    assert.strictEqual(out1Msgs[0].websocket.tpID, "1");
    assert.strictEqual(out1Msgs[0].websocket.originalData.event, "Push");

    const relRes = await helper
      .request()
      .post("/panel-standin/event")
      .send({ tpId: "1", path: "BTN1", event: "Release" })
      .expect(200);
    assert.deepStrictEqual(relRes.body, { delivered: 1 });

    await waitMs();
    assert.strictEqual(out1Msgs.length, 1);
    assert.strictEqual(out2Msgs.length, 1);
    assert.strictEqual(out2Msgs[0].websocket.originalData.event, "Release");
    assert.strictEqual(out2Msgs[0].websocket.originalData.event, "Release");
  });

  it("drops Release on click-type Button", async function () {
    const flow = [
      {
        id: "cmd1",
        type: "ui command",
        tpId: "1",
        path: "CLICK1",
        buttonType: "Button",
        eventType: "",
        outputs: 1,
        wires: [["out1"]],
      },
      { id: "out1", type: "helper" },
    ];

    await loadFlow(flow);
    const out1 = helper.getNode("out1");
    const msgs = [];
    out1.on("input", (msg) => msgs.push(msg));

    await helper
      .request()
      .post("/panel-standin/event")
      .send({ tpId: "1", path: "CLICK1", event: "Release" })
      .expect(200);

    await waitMs();
    assert.strictEqual(msgs.length, 0);

    await helper
      .request()
      .post("/panel-standin/event")
      .send({ tpId: "1", path: "CLICK1", event: "Push" })
      .expect(200);

    await waitMs();
    assert.strictEqual(msgs.length, 1);
    assert.strictEqual(msgs[0].websocket.originalData.event, "Push");
  });

  it("passes Slider value as string", async function () {
    const flow = [
      {
        id: "cmd1",
        type: "ui command",
        tpId: "1",
        path: "VOL",
        buttonType: "Slider",
        eventType: "",
        outputs: 1,
        minValue: "0",
        maxValue: "100",
        wires: [["out1"]],
      },
      { id: "out1", type: "helper" },
    ];

    await loadFlow(flow);
    const out1 = helper.getNode("out1");
    const msgs = [];
    out1.on("input", (msg) => msgs.push(msg));

    await helper
      .request()
      .post("/panel-standin/event")
      .send({ tpId: "1", path: "VOL", event: "Slide", value: 42 })
      .expect(200);

    await waitMs();
    assert.strictEqual(msgs.length, 1);
    assert.strictEqual(typeof msgs[0].websocket.originalData.value, "string");
    assert.strictEqual(msgs[0].websocket.originalData.value, "42");
    assert.strictEqual(msgs[0].websocket.originalData.event, "Slide");
    assert.strictEqual(msgs[0].websocket.originalData.type, "Slider");
    assert.strictEqual(msgs[0].websocket.originalData.value, "42");
  });

  it("never emits for invalid buttonType", async function () {
    const flow = [
      {
        id: "cmd1",
        type: "ui command",
        tpId: "1",
        path: "BAD",
        buttonType: "Knob",
        eventType: "",
        outputs: 1,
        wires: [["out1"]],
      },
      { id: "out1", type: "helper" },
    ];

    await loadFlow(flow);
    const out1 = helper.getNode("out1");
    const msgs = [];
    out1.on("input", (msg) => msgs.push(msg));

    await helper
      .request()
      .post("/panel-standin/event")
      .send({ tpId: "1", path: "BAD", event: "Push", value: 1 })
      .expect(200);

    await helper
      .request()
      .post("/panel-standin/event")
      .send({ tpId: "1", path: "BAD", event: "Slide", value: 50 })
      .expect(200);

    await waitMs();
    assert.strictEqual(msgs.length, 0);
  });

  it("replaces feedback state on plain object payload and removes missing fields", async function () {
    const flow = [
      {
        id: "fb1",
        type: "ui feedback",
        tpId: "1",
        path: "BTN1",
      },
    ];

    await loadFlow(flow);
    const fb1 = helper.getNode("fb1");

    await sendFeedback(fb1, {
      payload: {
        status: 1,
        text1: "On",
        text2: "Main",
        value: "1",
        page: "Home",
      },
    });

    await sendFeedback(fb1, {
      payload: {
        status: 2,
        text1: "Off",
      },
    });

    const stateRes = await helper.request().get("/panel-standin/state").expect(200);
    const panel = stateRes.body.panels["1"];
    assert.ok(panel);
    assert.strictEqual(panel.lastPage, "Home");

    const btn = panel.buttons["BTN1"];
    assert.strictEqual(btn.status, 2);
    assert.strictEqual(btn.text1, "Off");
    assert.strictEqual(Object.prototype.hasOwnProperty.call(btn, "text2"), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(btn, "value"), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(btn, "page"), false);
    assert.ok(btn.updatedAt);
  });

  it("updates only value and warns on scalar feedback payload", async function () {
    const flow = [
      {
        id: "fb1",
        type: "ui feedback",
        tpId: "1",
        path: "BTN1",
      },
    ];

    await loadFlow(flow);
    const fb1 = helper.getNode("fb1");

    await sendFeedback(fb1, {
      payload: {
        status: 1,
        text1: "Label",
        text2: "Sub",
        value: "0",
      },
    });

    const warns = [];
    const origWarn = fb1.warn.bind(fb1);
    fb1.warn = (msg) => {
      warns.push(msg);
      return origWarn(msg);
    };

    await sendFeedback(fb1, { payload: "75" });
    await sendFeedback(fb1, { payload: "80" });

    assert.strictEqual(warns.length, 1);
    assert.ok(warns[0].includes("payload is not an object"));

    const stateRes = await helper.request().get("/panel-standin/state").expect(200);
    const btn = stateRes.body.panels["1"].buttons["BTN1"];
    assert.strictEqual(btn.value, "80");
    assert.strictEqual(btn.status, 1);
    assert.strictEqual(btn.text1, "Label");
    assert.strictEqual(btn.text2, "Sub");
  });

  it("keeps previous status and warns when manifest rejects status", async function () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "standin-manifest-"));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, "panel1.json"),
      JSON.stringify({
        tpId: "1",
        buttons: {
          BTN1: { type: "Button", statuses: [1, 2] },
        },
      }),
      "utf8"
    );

    const flow = [
      {
        id: "fb1",
        type: "ui feedback",
        tpId: "1",
        path: "BTN1",
      },
    ];

    await loadFlow(flow);
    const loadedCount = standinNode._test.loadManifests(dir);
    assert.strictEqual(loadedCount, 1);

    const fb1 = helper.getNode("fb1");
    await sendFeedback(fb1, {
      payload: { status: 1, text1: "Valid" },
    });

    const warns = [];
    const origWarn = fb1.warn.bind(fb1);
    fb1.warn = (msg) => {
      warns.push(msg);
      return origWarn(msg);
    };

    await sendFeedback(fb1, {
      payload: { status: 99, text1: "Invalid" },
    });

    assert.strictEqual(warns.length, 1);
    assert.ok(warns[0].includes("status 99"));

    const stateRes = await helper.request().get("/panel-standin/state").expect(200);
    const btn = stateRes.body.panels["1"].buttons["BTN1"];
    assert.strictEqual(btn.status, 1);
    assert.strictEqual(btn.text1, "Invalid");
  });

  it("returns 404 from POST /panel-standin/event when no node matches and 200 when one matches", async function () {
    const res404 = await helper
      .request()
      .post("/panel-standin/event")
      .send({ tpId: "1", path: "MISSING", event: "Push" })
      .expect(404);
    assert.ok(res404.body.error);

    const flow = [
      {
        id: "cmd1",
        type: "ui command",
        tpId: "1",
        path: "BTN1",
        buttonType: "Button",
        eventType: "",
        outputs: 1,
        wires: [[]],
      },
    ];
    await loadFlow(flow);

    const res200 = await helper
      .request()
      .post("/panel-standin/event")
      .send({ tpId: "1", path: "BTN1", event: "Push" })
      .expect(200);
    assert.deepStrictEqual(res200.body, { delivered: 1 });
  });

  it("shows stored feedback and registered nodes in GET /panel-standin/state", async function () {
    const flow = [
      {
        id: "cmd1",
        type: "ui command",
        tpId: "2",
        path: "PLAY",
        buttonType: "Button",
        eventType: "",
        outputs: 1,
        wires: [[]],
      },
      {
        id: "fb1",
        type: "ui feedback",
        tpId: "2",
        path: "PLAY",
      },
    ];

    await loadFlow(flow);
    const fb1 = helper.getNode("fb1");
    await sendFeedback(fb1, {
      payload: { status: 2, text1: "Playing", value: "ON", page: "Media" },
    });

    const stateRes = await helper.request().get("/panel-standin/state").expect(200);
    assert.strictEqual(stateRes.body.commandNodes.length, 1);
    assert.strictEqual(stateRes.body.feedbackNodes.length, 1);
    assert.strictEqual(stateRes.body.panels["2"].lastPage, "Media");
    assert.strictEqual(stateRes.body.panels["2"].buttons["PLAY"].status, 2);
    assert.strictEqual(stateRes.body.panels["2"].buttons["PLAY"].text1, "Playing");
    assert.strictEqual(stateRes.body.panels["2"].buttons["PLAY"].value, "ON");
  });
});
