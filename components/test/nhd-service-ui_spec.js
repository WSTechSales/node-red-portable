"use strict";

const assert = require("node:assert/strict");
const helper = require("node-red-node-test-helper");
const functionNode = require("@node-red/nodes/core/function/10-function.js");
const statusNode = require("@node-red/nodes/core/common/25-status.js");
const component = require("../nhd-service-ui.json");
const { NO_SEND_MARGIN_MS, wait, readEnvDefaults, createWaiter } = require("./wait_helpers");

helper.init(require.resolve("node-red"));

const template = component.find(n => n.type === "subflow");
const defaults = readEnvDefaults(template);
const CAT_SLOTS = defaults.CAT_SLOTS;
const TGT_SLOTS = defaults.TGT_SLOTS;
const FB_PER_EMIT = (2 + CAT_SLOTS) + (2 + TGT_SLOTS);
const HOLD_MS = 120;
const TICK_MS = 60;

function sampleNhd(overrides = {}) {
    return {
        online: true,
        endpoints: {
            inputs: {
                "1": "IN1-Media",
                "2": "IN2-BYOD"
            },
            outputs: {
                "1": "OUT1-Main",
                "2": "OUT2-Lounge",
                "3": "OUT3-Patio"
            }
        },
        groups: {
            Patio: ["out3"],
            Lobby: ["out2", "out1"],
            Empty: []
        },
        rebooting: {},
        ...overrides
    };
}

function buildFlow(envOverrides = {}) {
    const numTypes = new Set(["CAT_SLOTS", "TGT_SLOTS", "HOLD_MS", "TICK_MS"]);
    const env = [
        { name: "HOLD_MS", type: "num", value: String(HOLD_MS) },
        { name: "TICK_MS", type: "num", value: String(TICK_MS) },
        ...Object.entries(envOverrides).map(([name, val]) => ({
            name,
            type: numTypes.has(name) ? "num" : "str",
            value: String(val)
        }))
    ];
    return [
        { id: "tab", type: "tab", label: "Test" },
        ...component,
        { id: "ui_in", type: "helper", z: "tab", x: 100, y: 100, wires: [["svc"]] },
        {
            id: "svc",
            z: "tab",
            x: 240,
            y: 100,
            type: `subflow:${template.id}`,
            env,
            wires: [["out_reboot"], ["out_fb"]]
        },
        { id: "out_reboot", type: "helper", z: "tab", x: 420, y: 60, wires: [] },
        { id: "out_fb", type: "helper", z: "tab", x: 420, y: 120, wires: [] },
        { id: "watch", type: "status", z: "tab", x: 240, y: 180, scope: ["svc"], wires: [["status_out"]] },
        { id: "status_out", type: "helper", z: "tab", x: 420, y: 180, wires: [] }
    ];
}

function cloneEndpoint(val) {
    return Array.isArray(val) ? [...val] : val;
}

describe("nhd-service-ui component", function () {
    this.timeout(10000);

    let globalCtx;
    let received;
    let waiter;

    beforeEach(done => {
        helper.startServer(done);
    });

    afterEach(done => {
        helper.unload().then(() => helper.stopServer(done));
    });

    async function load(envOverrides = {}, nhd = sampleNhd()) {
        const cfg = { ...defaults, ...envOverrides };
        const fbPerEmit = 4 + cfg.CAT_SLOTS + cfg.TGT_SLOTS;
        received = { reboots: [], feedback: [], byPath: {}, status: [], fbPerEmit };
        waiter = createWaiter();
        await helper.load([functionNode, statusNode], buildFlow(envOverrides));
        globalCtx = helper.getNode("ui_in").context().global;
        globalCtx.set("nhd", nhd);

        helper.getNode("out_reboot").on("input", msg => {
            received.reboots.push({ endpoint: cloneEndpoint(msg.endpoint) });
            waiter.notify();
        });
        helper.getNode("out_fb").on("input", msg => {
            received.feedback.push(msg);
            received.byPath[msg.path] = msg.payload;
            waiter.notify();
        });
        helper.getNode("status_out").on("input", msg => {
            received.status.push(msg.status);
            waiter.notify();
        });
    }

    function mark() {
        return {
            reboots: received.reboots.length,
            feedback: received.feedback.length
        };
    }

    function waitForEmit(before, label, { reboots = 0, emits = 1 } = {}) {
        const expectedFb = before.feedback + emits * received.fbPerEmit;
        const expectedRb = before.reboots + reboots;
        return waiter.waitFor(
            () => received.feedback.length >= expectedFb && received.reboots.length >= expectedRb,
            label
        );
    }

    async function sendRefresh(label = "refresh") {
        const before = mark();
        helper.getNode("ui_in").send({ topic: "nhd.refresh", payload: true });
        await waitForEmit(before, label);
    }

    function sendPanel(path, event = "Push") {
        helper.getNode("ui_in").send({ path, websocket: { originalData: { event } } });
    }

    it("lists the 5 ADR 0025 categories and Controller target on refresh", async () => {
        await load();
        await sendRefresh();

        assert.equal(received.byPath.NHD_SVC_CAT1.text1, "Controller");
        assert.equal(received.byPath.NHD_SVC_CAT1.status, 2);
        assert.equal(received.byPath.NHD_SVC_CAT2.text1, "All endpoints");
        assert.equal(received.byPath.NHD_SVC_CAT2.text2, "5 devices");
        assert.equal(received.byPath.NHD_SVC_CAT3.text1, "Encoders");
        assert.equal(received.byPath.NHD_SVC_CAT3.text2, "2 encoders");
        assert.equal(received.byPath.NHD_SVC_CAT4.text1, "Decoders");
        assert.equal(received.byPath.NHD_SVC_CAT4.text2, "3 decoders");
        assert.equal(received.byPath.NHD_SVC_CAT5.text1, "Zones");
        assert.equal(received.byPath.NHD_SVC_CAT5.text2, "2 zones");

        assert.equal(received.byPath.NHD_SVC_TGT1.text1, "Controller");
        assert.equal(received.byPath.NHD_SVC_TGT1.status, 1);
        assert.equal(received.byPath.NHD_SVC_TGT2.status, 3);
        assert.equal(received.byPath.NHD_SVC_TGT2.text1, "");
    });

    it("never reboots on a tap; holding past HOLD_MS emits controller reboot once", async () => {
        await load();
        await sendRefresh();

        sendPanel("NHD_SVC_TGT1", "Push");
        await wait(Math.floor(HOLD_MS / 2));
        sendPanel("NHD_SVC_TGT1", "Release");
        await wait(HOLD_MS + NO_SEND_MARGIN_MS);
        assert.equal(received.reboots.length, 0);

        const before = mark();
        sendPanel("NHD_SVC_TGT1", "Push");
        await waitForEmit(before, "controller reboot hold", { reboots: 1 });
        sendPanel("NHD_SVC_TGT1", "Release");
        await wait(HOLD_MS + NO_SEND_MARGIN_MS);

        assert.deepEqual(received.reboots, [{ endpoint: "controller" }]);
    });

    it("never reboots while the NHD online state is still unknown (before the first Watchdog)", async () => {
        await load();
        const nhd = sampleNhd();
        delete nhd.online;
        globalCtx.set("nhd", nhd);
        await sendRefresh("online unknown");

        sendPanel("NHD_SVC_TGT1", "Push");
        await wait(HOLD_MS + NO_SEND_MARGIN_MS);
        sendPanel("NHD_SVC_TGT1", "Release");
        await wait(NO_SEND_MARGIN_MS);
        assert.deepEqual(received.reboots, []);
    });

    it("lists All tile first for All endpoints, Encoders, Decoders and Zones", async () => {
        await load();
        await sendRefresh();

        // All endpoints
        let before = mark();
        sendPanel("NHD_SVC_CAT2", "Push");
        await waitForEmit(before, "All endpoints category");
        assert.equal(received.byPath.NHD_SVC_TGT1.text1, "All endpoints");
        assert.equal(received.byPath.NHD_SVC_TGT2.text1, "Media");
        assert.equal(received.byPath.NHD_SVC_TGT3.text1, "BYOD");
        assert.equal(received.byPath.NHD_SVC_TGT4.text1, "Main");
        assert.equal(received.byPath.NHD_SVC_TGT5.text1, "Lounge");
        assert.equal(received.byPath.NHD_SVC_TGT6.text1, "Patio");

        // Zones (alphabetical, Empty omitted)
        before = mark();
        sendPanel("NHD_SVC_CAT5", "Push");
        await waitForEmit(before, "Zones category");
        assert.equal(received.byPath.NHD_SVC_TGT1.text1, "All zones");
        assert.equal(received.byPath.NHD_SVC_TGT2.text1, "Lobby");
        assert.equal(received.byPath.NHD_SVC_TGT3.text1, "Patio");
        assert.equal(received.byPath.NHD_SVC_TGT4.status, 3);

        // Hold Lobby zone -> sends group:Lobby
        before = mark();
        sendPanel("NHD_SVC_TGT2", "Push");
        await waitForEmit(before, "Lobby zone reboot", { reboots: 1 });
        sendPanel("NHD_SVC_TGT2", "Release");
        assert.deepEqual(received.reboots[0], { endpoint: "group:Lobby" });
    });

    it("reboots individual decoders and All decoders", async () => {
        await load();
        await sendRefresh();

        let before = mark();
        sendPanel("NHD_SVC_CAT4", "Push");
        await waitForEmit(before, "Decoders category");
        assert.equal(received.byPath.NHD_SVC_TGT1.text1, "All decoders");
        assert.equal(received.byPath.NHD_SVC_TGT2.text1, "Main");
        assert.equal(received.byPath.NHD_SVC_TGT3.text1, "Lounge");
        assert.equal(received.byPath.NHD_SVC_TGT4.text1, "Patio");

        before = mark();
        sendPanel("NHD_SVC_TGT3", "Push");
        await waitForEmit(before, "single decoder reboot", { reboots: 1 });
        sendPanel("NHD_SVC_TGT3", "Release");

        before = mark();
        sendPanel("NHD_SVC_TGT1", "Push");
        await waitForEmit(before, "all decoders reboot", { reboots: 1 });
        sendPanel("NHD_SVC_TGT1", "Release");

        assert.deepEqual(received.reboots, [
            { endpoint: "out2" },
            { endpoint: ["out1", "out2", "out3"] }
        ]);
    });

    it("pages targets with TGT_NEXT and TGT_PREV and cancels holds on page change", async () => {
        await load({ TGT_SLOTS: 2 });
        await sendRefresh();

        let before = mark();
        sendPanel("NHD_SVC_CAT4", "Push");
        await waitForEmit(before, "Decoders category");
        assert.equal(received.byPath.NHD_SVC_TGT_NEXT.text2, "1/2");
        assert.equal(received.byPath.NHD_SVC_TGT_NEXT.status, 1);
        assert.equal(received.byPath.NHD_SVC_TGT_PREV.status, 2);

        // Start hold on page 1 then flip to page 2
        sendPanel("NHD_SVC_TGT2", "Push");
        await wait(20);
        before = mark();
        sendPanel("NHD_SVC_TGT_NEXT", "Push");
        await waitForEmit(before, "TGT_NEXT");
        assert.equal(received.byPath.NHD_SVC_TGT_NEXT.text2, "2/2");
        assert.equal(received.byPath.NHD_SVC_TGT1.text1, "Lounge");
        assert.equal(received.byPath.NHD_SVC_TGT2.text1, "Patio");

        await wait(HOLD_MS + NO_SEND_MARGIN_MS);
        assert.equal(received.reboots.length, 0);
    });

    it("shows Rebooting m:ss from global.nhd.rebooting and keeps controller rebooting while offline", async () => {
        await load();
        await sendRefresh();

        // Controller rebooting while online
        globalCtx.set("nhd", sampleNhd({ rebooting: { controller: true } }));
        await sendRefresh("controller rebooting");
        assert.match(received.byPath.NHD_SVC_TGT1.text2, /^Rebooting 0:0\d$/);
        assert.equal(received.byPath.NHD_SVC_TGT1.status, 2);
        assert.match(received.byPath.NHD_SVC_CAT1.text2, /^Rebooting 0:0\d$/);

        // Controller drops offline during reboot
        globalCtx.set("nhd", sampleNhd({ online: false, rebooting: { controller: true } }));
        await sendRefresh("controller offline during reboot");
        assert.match(received.byPath.NHD_SVC_TGT1.text2, /^Rebooting 0:0\d$/);
        assert.equal(received.byPath.NHD_SVC_TGT1.status, 2);
        assert.equal(received.byPath.NHD_SVC_CAT4.text2, "Offline");

        // Suppresses re-triggering hold while rebooting
        sendPanel("NHD_SVC_TGT1", "Push");
        await wait(HOLD_MS + NO_SEND_MARGIN_MS);
        assert.equal(received.reboots.length, 0);

        // Back online with rebooting cleared
        globalCtx.set("nhd", sampleNhd({ online: true, rebooting: {} }));
        await sendRefresh("controller back online");
        assert.equal(received.byPath.NHD_SVC_TGT1.status, 1);
        assert.match(received.byPath.NHD_SVC_TGT1.text2, /^hold /);
    });

    it("shows Rebooting m:ss on Decoders category and individual target, clearing when rebooting empties", async () => {
        await load();
        await sendRefresh();

        let before = mark();
        sendPanel("NHD_SVC_CAT4", "Push");
        await waitForEmit(before, "Decoders category");

        globalCtx.set("nhd", sampleNhd({ rebooting: { out2: true } }));
        await sendRefresh("out2 rebooting");
        assert.match(received.byPath.NHD_SVC_CAT4.text2, /^Rebooting 0:0\d$/);
        assert.match(received.byPath.NHD_SVC_TGT1.text2, /^Rebooting 0:0\d$/);
        assert.match(received.byPath.NHD_SVC_TGT2.text2, /^hold /);
        assert.match(received.byPath.NHD_SVC_TGT3.text2, /^Rebooting 0:0\d$/);
        assert.equal(received.byPath.NHD_SVC_TGT3.status, 2);

        globalCtx.set("nhd", sampleNhd({ rebooting: {} }));
        await sendRefresh("out2 cleared");
        assert.equal(received.byPath.NHD_SVC_CAT4.text2, "3 decoders");
        assert.equal(received.byPath.NHD_SVC_TGT3.status, 1);
    });

    it("redraws instead of acting when state changes silently before Push (shown snapshot)", async () => {
        await load();
        await sendRefresh();

        let before = mark();
        sendPanel("NHD_SVC_CAT5", "Push");
        await waitForEmit(before, "Zones category");
        // Panel drew Lobby at TGT2
        assert.equal(received.byPath.NHD_SVC_TGT2.text1, "Lobby");

        // Silently add Alpha so Alpha shifts into TGT2 with no refresh
        globalCtx.set("nhd", sampleNhd({
            groups: {
                Alpha: ["out1"],
                Lobby: ["out2", "out1"],
                Patio: ["out3"]
            }
        }));

        before = mark();
        sendPanel("NHD_SVC_TGT2", "Push");
        await waitForEmit(before, "redraw on stale slot");
        assert.equal(received.byPath.NHD_SVC_TGT2.text1, "Alpha");
        await wait(HOLD_MS + NO_SEND_MARGIN_MS);
        sendPanel("NHD_SVC_TGT2", "Release");
        assert.equal(received.reboots.length, 0);
    });

    it("cancels an active hold on _BACK without emitting reboot", async () => {
        await load();
        await sendRefresh();

        sendPanel("NHD_SVC_TGT1", "Push");
        await wait(20);
        const before = mark();
        sendPanel("NHD_SVC_BACK", "Push");
        await waitForEmit(before, "BACK clears hold");

        await wait(HOLD_MS + NO_SEND_MARGIN_MS);
        assert.equal(received.reboots.length, 0);
    });

    it("suppresses holds while offline and falls back on non-positive HOLD_MS", async () => {
        await load({ HOLD_MS: 0 }, sampleNhd({ online: false }));
        await sendRefresh();

        assert.equal(received.byPath.NHD_SVC_TGT1.text2, "Offline");
        sendPanel("NHD_SVC_TGT1", "Push");
        await wait(100);
        assert.equal(received.reboots.length, 0);
    });

    it("handles combined TRX endpoints and single-endpoint All tiles cleanly", async () => {
        await load({}, sampleNhd({
            endpoints: {
                inputs: { "3": "IN3OUT6-BluRay-Lounge" },
                outputs: { "6": "IN3OUT6-BluRay-Lounge" }
            },
            groups: { Lounge: ["out6"] }
        }));
        await sendRefresh();

        let before = mark();
        sendPanel("NHD_SVC_CAT3", "Push");
        await waitForEmit(before, "Encoders");
        assert.equal(received.byPath.NHD_SVC_TGT1.text1, "All encoders");
        assert.equal(received.byPath.NHD_SVC_TGT2.text1, "BluRay");

        before = mark();
        sendPanel("NHD_SVC_TGT1", "Push");
        await waitForEmit(before, "All encoders single id", { reboots: 1 });
        sendPanel("NHD_SVC_TGT1", "Release");
        assert.deepEqual(received.reboots[0], { endpoint: "in3" });

        // Rebooting both in3 and out6 displays Rebooting m:ss on the encoder
        globalCtx.set("nhd", sampleNhd({
            endpoints: {
                inputs: { "3": "IN3OUT6-BluRay-Lounge" },
                outputs: { "6": "IN3OUT6-BluRay-Lounge" }
            },
            groups: { Lounge: ["out6"] },
            rebooting: { in3: true, out6: true }
        }));
        await sendRefresh("combined TRX rebooting");
        assert.match(received.byPath.NHD_SVC_TGT2.text2, /^Rebooting 0:0\d$/);
        assert.equal(received.byPath.NHD_SVC_TGT2.status, 2);
    });

    it("stops the reboot tick timer once rebooting clears", async () => {
        await load();
        await sendRefresh();

        globalCtx.set("nhd", sampleNhd({ rebooting: { controller: true } }));
        await sendRefresh("start reboot tick");
        const beforeTick = mark();
        await waitForEmit(beforeTick, "tick fires while rebooting");

        globalCtx.set("nhd", sampleNhd({ rebooting: {} }));
        await sendRefresh("stop reboot tick");
        const afterClear = received.feedback.length;
        await wait(TICK_MS * 3);
        assert.equal(received.feedback.length, afterClear);
    });
});
