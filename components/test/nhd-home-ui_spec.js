"use strict";

const assert = require("node:assert/strict");
const helper = require("node-red-node-test-helper");
const functionNode = require("@node-red/nodes/core/function/10-function.js");
const statusNode = require("@node-red/nodes/core/common/25-status.js");
const component = require("../nhd-home-ui.json");
const { NO_SEND_MARGIN_MS, wait, readEnvDefaults, createWaiter } = require("./wait_helpers");

helper.init(require.resolve("node-red"));

const template = component.find(n => n.type === "subflow");
const defaults = readEnvDefaults(template);
const FB_PER_EMIT = 3;
const BANNER_HOLD_MS = 120;
const ACK_TIMEOUT_MS = 150;
const TICK_MS = 400;

function sampleNhd(overrides = {}) {
    return {
        online: true,
        onlineSince: Date.now() - 65000,
        endpoints: {
            outputs: {
                "1": "OUT1-Main",
                "2": "OUT2-Lounge",
                "3": "OUT3-Patio"
            }
        },
        displayPower: {
            out1: "on",
            out2: "on",
            out3: "on"
        },
        displayPowerAt: {},
        ...overrides
    };
}

function buildFlow(envOverrides = {}) {
    const numTypes = new Set(["BANNER_HOLD_MS", "ACK_TIMEOUT_MS", "TICK_MS"]);
    const env = [
        { name: "BANNER_HOLD_MS", type: "num", value: String(BANNER_HOLD_MS) },
        { name: "ACK_TIMEOUT_MS", type: "num", value: String(ACK_TIMEOUT_MS) },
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
        { id: "ui_in", type: "helper", z: "tab", x: 100, y: 100, wires: [["home"]] },
        {
            id: "home",
            z: "tab",
            x: 240,
            y: 100,
            type: `subflow:${template.id}`,
            env,
            wires: [["out_on"], ["out_off"], ["out_fb"]]
        },
        { id: "out_on", type: "helper", z: "tab", x: 420, y: 40, wires: [] },
        { id: "out_off", type: "helper", z: "tab", x: 420, y: 100, wires: [] },
        { id: "out_fb", type: "helper", z: "tab", x: 420, y: 160, wires: [] },
        { id: "watch", type: "status", z: "tab", x: 240, y: 220, scope: ["home"], wires: [["status_out"]] },
        { id: "status_out", type: "helper", z: "tab", x: 420, y: 220, wires: [] }
    ];
}

function cloneOutput(val) {
    return Array.isArray(val) ? [...val] : val;
}

describe("nhd-home-ui component", function () {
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
        received = { on: [], off: [], feedback: [], byPath: {}, pages: [], status: [] };
        waiter = createWaiter();
        await helper.load([functionNode, statusNode], buildFlow(envOverrides));
        globalCtx = helper.getNode("ui_in").context().global;
        globalCtx.set("nhd", nhd);

        helper.getNode("out_on").on("input", msg => {
            received.on.push({ output: cloneOutput(msg.output) });
            waiter.notify();
        });
        helper.getNode("out_off").on("input", msg => {
            received.off.push({ output: cloneOutput(msg.output) });
            waiter.notify();
        });
        helper.getNode("out_fb").on("input", msg => {
            received.feedback.push(msg);
            received.byPath[msg.path] = msg.payload;
            if (msg.payload && msg.payload.page) received.pages.push({ path: msg.path, page: msg.payload.page });
            waiter.notify();
        });
        helper.getNode("status_out").on("input", msg => {
            received.status.push(msg.status);
            waiter.notify();
        });
    }

    function mark() {
        return {
            on: received.on.length,
            off: received.off.length,
            feedback: received.feedback.length,
            pages: received.pages.length
        };
    }

    function waitForEmit(before, label, { on = 0, off = 0, emits = 1, pages = 0 } = {}) {
        const expectedFb = before.feedback + emits * FB_PER_EMIT;
        return waiter.waitFor(
            () => received.feedback.length >= expectedFb
                && received.on.length >= before.on + on
                && received.off.length >= before.off + off
                && received.pages.length >= before.pages + pages,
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

    it("shows online uptime from global.nhd.onlineSince (including 1970 epochs) and offline state", async () => {
        assert.equal(defaults.BANNER_HOLD_MS, 2000);
        assert.equal(defaults.ACK_TIMEOUT_MS, 15000);

        await load({}, sampleNhd({ online: true, onlineSince: Date.now() - 3723000 }));
        await sendRefresh();
        assert.equal(received.byPath.NHD_HOME_STATUS.text1, "NHD Online");
        assert.equal(received.byPath.NHD_HOME_STATUS.status, 2);
        assert.match(received.byPath.NHD_HOME_STATUS.text2, /^Up 1:02:0\d$/);

        // 1970 epoch accepted (Q43 SYN-CTL clock)
        globalCtx.set("nhd", sampleNhd({ online: true, onlineSince: 1000 }));
        await sendRefresh("1970 epoch");
        assert.match(received.byPath.NHD_HOME_STATUS.text2, /^Up \d+d \d+:\d{2}$/);

        // Offline
        globalCtx.set("nhd", sampleNhd({ online: false, onlineSince: null }));
        await sendRefresh("offline");
        assert.equal(received.byPath.NHD_HOME_STATUS.text1, "NHD Offline");
        assert.equal(received.byPath.NHD_HOME_STATUS.text2, "Offline");
        assert.equal(received.byPath.NHD_HOME_STATUS.status, 1);
        assert.equal(received.byPath.NHD_HOME_DISP_ON.text2, "Offline");
        assert.equal(received.byPath.NHD_HOME_DISP_OFF.text2, "Offline");
    });

    it("opens SERVICE_KEYPAD_PAGE on 2 s banner hold (online and offline) and ignores short taps", async () => {
        await load({ SERVICE_KEYPAD_PAGE: "P8" }, sampleNhd({ online: false, onlineSince: null }));
        await sendRefresh();

        sendPanel("NHD_HOME_STATUS", "Push");
        await wait(Math.floor(BANNER_HOLD_MS / 2));
        sendPanel("NHD_HOME_STATUS", "Release");
        await wait(BANNER_HOLD_MS + NO_SEND_MARGIN_MS);
        assert.equal(received.pages.length, 0);

        const before = mark();
        sendPanel("NHD_HOME_STATUS", "Push");
        await waitForEmit(before, "banner hold opens P8", { pages: 1 });
        sendPanel("NHD_HOME_STATUS", "Release");

        assert.deepEqual(received.pages, [{ path: "NHD_HOME_STATUS", page: "P8" }]);
    });

    it("sends Displays On to every decoder and reports decoders without displayPowerAt >= sentAt", async () => {
        // displayPower is already "on" for all 3, but displayPowerAt is empty/stale
        const nhd = sampleNhd({
            displayPower: { out1: "on", out2: "on", out3: "on" },
            displayPowerAt: { out1: Date.now() - 5000 }
        });
        await load({}, nhd);
        await sendRefresh();

        const before = mark();
        sendPanel("NHD_HOME_DISP_ON", "Push");
        await waitForEmit(before, "Displays On sent", { on: 1 });
        assert.deepEqual(received.on, [{ output: [1, 2, 3] }]);
        assert.equal(received.byPath.NHD_HOME_DISP_ON.text2, "Waiting...");

        // Only out2 gets a fresh echo timestamp >= sentAt
        const afterSend = mark();
        globalCtx.set("nhd", {
            ...nhd,
            displayPowerAt: { out1: nhd.displayPowerAt.out1, out2: Date.now() }
        });
        await waitForEmit(afterSend, "Displays On 15 s deadline");
        await waiter.waitFor(() => received.byPath.NHD_HOME_DISP_ON.text2 !== "Waiting...", "deadline result");
        assert.equal(received.byPath.NHD_HOME_DISP_ON.text2, "No ack: OUT1, OUT3");
        assert.equal(received.byPath.NHD_HOME_DISP_ON.status, 1);
    });

    it("shows All acked (status 2) when every decoder echoes with displayPowerAt >= sentAt", async () => {
        const nhd = sampleNhd();
        await load({}, nhd);
        await sendRefresh();

        const before = mark();
        sendPanel("NHD_HOME_DISP_OFF", "Push");
        await waitForEmit(before, "Displays Off sent", { off: 1 });
        assert.deepEqual(received.off, [{ output: [1, 2, 3] }]);

        const afterSend = mark();
        const t = Date.now();
        globalCtx.set("nhd", {
            ...nhd,
            displayPowerAt: { out1: t, out2: t, out3: t }
        });
        await waitForEmit(afterSend, "Displays Off all acked");
        await waiter.waitFor(() => received.byPath.NHD_HOME_DISP_OFF.text2 !== "Waiting...", "all acked result");
        assert.equal(received.byPath.NHD_HOME_DISP_OFF.text2, "All acked");
        assert.equal(received.byPath.NHD_HOME_DISP_OFF.status, 2);
    });

    it("redraws instead of sending when decoders change silently before Push (shown snapshot)", async () => {
        await load({}, sampleNhd());
        await sendRefresh();

        // Silently add OUT4 with no refresh
        globalCtx.set("nhd", sampleNhd({
            endpoints: {
                outputs: {
                    "1": "OUT1-Main",
                    "2": "OUT2-Lounge",
                    "3": "OUT3-Patio",
                    "4": "OUT4-Bar"
                }
            }
        }));

        const before = mark();
        sendPanel("NHD_HOME_DISP_ON", "Push");
        await waitForEmit(before, "redraw on stale snapshot");
        assert.equal(received.on.length, 0);

        // Next tap sees the updated snapshot and sends all 4
        const before2 = mark();
        sendPanel("NHD_HOME_DISP_ON", "Push");
        await waitForEmit(before2, "send all 4", { on: 1 });
        assert.deepEqual(received.on, [{ output: [1, 2, 3, 4] }]);
    });

    it("suppresses Displays On/Off while offline or with no decoders", async () => {
        await load({}, sampleNhd({ online: false }));
        await sendRefresh();

        sendPanel("NHD_HOME_DISP_ON", "Push");
        sendPanel("NHD_HOME_DISP_OFF", "Push");
        await wait(80);
        assert.equal(received.on.length, 0);
        assert.equal(received.off.length, 0);

        globalCtx.set("nhd", sampleNhd({ online: true, endpoints: { outputs: {} } }));
        await sendRefresh("no decoders");
        assert.equal(received.byPath.NHD_HOME_DISP_ON.text2, "No decoders");
        sendPanel("NHD_HOME_DISP_ON", "Push");
        await wait(80);
        assert.equal(received.on.length, 0);
    });

    it("supersedes an earlier pending check when Displays Off is pressed after Displays On", async () => {
        const nhd = sampleNhd();
        await load({}, nhd);
        await sendRefresh();

        let before = mark();
        sendPanel("NHD_HOME_DISP_ON", "Push");
        await waitForEmit(before, "Displays On");

        before = mark();
        sendPanel("NHD_HOME_DISP_OFF", "Push");
        await waitForEmit(before, "Displays Off supersedes On", { off: 1 });
        assert.equal(received.byPath.NHD_HOME_DISP_ON.text2, "");
        assert.equal(received.byPath.NHD_HOME_DISP_OFF.text2, "Waiting...");

        const afterOff = mark();
        const t = Date.now();
        globalCtx.set("nhd", {
            ...nhd,
            displayPowerAt: { out1: t, out2: t, out3: t }
        });
        await waitForEmit(afterOff, "Displays Off deadline");
        await waiter.waitFor(() => received.byPath.NHD_HOME_DISP_OFF.text2 !== "Waiting...", "off deadline result");
        assert.equal(received.byPath.NHD_HOME_DISP_OFF.text2, "All acked");
        assert.equal(received.byPath.NHD_HOME_DISP_ON.text2, "");
    });

    it("emits scalar output for a single decoder", async () => {
        await load({}, sampleNhd({ endpoints: { outputs: { "1": "OUT1-Main" } } }));
        await sendRefresh();

        const before = mark();
        sendPanel("NHD_HOME_DISP_ON", "Push");
        await waitForEmit(before, "single decoder on", { on: 1 });
        assert.deepEqual(received.on, [{ output: 1 }]);
    });

    it("stops uptime tick when offline", async () => {
        await load({ TICK_MS: 60 }, sampleNhd({ online: true, onlineSince: Date.now() - 5000 }));
        await sendRefresh("initial online");

        globalCtx.set("nhd", sampleNhd({ online: false, onlineSince: null }));
        await sendRefresh("offline stops tick");
        await waiter.waitFor(() => received.byPath.NHD_HOME_STATUS.text1 === "NHD Offline", "offline banner");
        const countAfterOffline = received.feedback.length;
        await wait(200);
        assert.equal(received.feedback.length, countAfterOffline);
    });

    it("ticks uptime while online with valid onlineSince", async () => {
        await load({ TICK_MS: 60 }, sampleNhd({ online: true, onlineSince: Date.now() - 5000 }));
        await sendRefresh("initial online");
        const beforeTick = mark();
        await waitForEmit(beforeTick, "uptime tick");
        assert.match(received.byPath.NHD_HOME_STATUS.text2, /^Up 0:0\d$/);
    });
});
