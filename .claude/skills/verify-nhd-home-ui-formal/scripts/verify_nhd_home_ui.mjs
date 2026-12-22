#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const args = process.argv.slice(2);
const selfTest = args.includes("--self-test");
const repoRoot = path.resolve(import.meta.dirname, "../../../..");
const fileArg = args.find((a) => !a.startsWith("--"));
const componentPath = fileArg
  ? path.resolve(fileArg)
  : path.join(repoRoot, "components/nhd-home-ui.json");

const flow = JSON.parse(fs.readFileSync(componentPath, "utf8"));
const source = flow.find((n) => n.id === "avcomp_nhu_fn");
if (!source) {
  console.error(`FAIL: Node avcomp_nhu_fn not found in ${componentPath}`);
  process.exit(1);
}

const DEFAULT_CFG = {
  BANNER_HOLD_MS: 2000,
  ACK_TIMEOUT_MS: 15000,
  TICK_MS: 1000,
  PREFIX: "nhd",
  PATH_PREFIX: "NHD_HOME",
  SERVICE_KEYPAD_PAGE: "P8",
};

function clone(v) {
  return v === undefined ? undefined : structuredClone(v);
}

function makeHarness(fnSource, cfgOverrides = {}, initialNhd = {}) {
  const cfg = { ...DEFAULT_CFG, ...cfgOverrides };
  let now = 100000;
  let nextTimerId = 1;
  const timers = new Map();
  const nodeCtx = new Map();
  let globalNhd = clone(initialNhd);
  let globalWrites = 0;
  let flowAccess = 0;
  const events = { on: [], off: [], feedbacks: [], statuses: [], pages: [] };

  class VirtualDate extends Date {
    constructor(...a) {
      super(...(a.length ? a : [now]));
    }
    static now() {
      return now;
    }
  }

  function vSetTimeout(cb, ms) {
    const id = nextTimerId++;
    const delay = Math.max(0, Number(ms) || 0);
    timers.set(id, { id, cb, dueAt: now + delay });
    return id;
  }

  function vClearTimeout(id) {
    timers.delete(id);
  }

  const sandbox = {
    Date: VirtualDate,
    Math,
    Number,
    String,
    Boolean,
    Object,
    Array,
    RegExp,
    JSON,
    setTimeout: vSetTimeout,
    clearTimeout: vClearTimeout,
    context: {
      get: (k) => nodeCtx.get(k),
      set: (k, v) => {
        if (k !== "state") throw new Error(`I7 violation: node context key "${k}"`);
        nodeCtx.set(k, v);
      },
    },
    global: {
      get: (k) => (k === cfg.PREFIX ? clone(globalNhd) : undefined),
      set: () => {
        globalWrites++;
        throw new Error("I7 violation: global.set called");
      },
    },
    flow: {
      get: () => {
        flowAccess++;
        throw new Error("I7 violation: flow.get called");
      },
      set: () => {
        flowAccess++;
        throw new Error("I7 violation: flow.set called");
      },
    },
    env: {
      get: (k) => cfg[k],
    },
    node: {
      status: (s) => events.statuses.push({ ...s }),
      send: (arr) => {
        if (arr[0]) events.on.push(clone(arr[0]));
        if (arr[1]) events.off.push(clone(arr[1]));
        if (arr[2]) {
          const fb = clone(arr[2]);
          events.feedbacks.push(fb);
          for (const item of fb) {
            if (item.payload && item.payload.page !== undefined) {
              events.pages.push({ path: item.path, page: item.payload.page });
            }
          }
        }
      },
    },
    msg: {},
  };

  vm.createContext(sandbox);
  vm.runInContext(fnSource.initialize, sandbox);
  const compiledFunc = vm.runInContext(`(function(msg) {\n${fnSource.func}\n})`, sandbox);
  const compiledFinalize = vm.runInContext(`(function() {\n${fnSource.finalize}\n})`, sandbox);

  function checkFeedback(fb) {
    assert.equal(fb.length, 3, `I3: feedback length ${fb.length} !== 3`);
    for (const item of fb) {
      const p = item.payload;
      assert.equal(typeof item.path, "string", "I3: path must be string");
      assert.equal(typeof p.text1, "string", "I3: text1 must be string");
      assert.equal(typeof p.text2, "string", "I3: text2 must be string");
      assert.equal(typeof p.value, "string", "I3: value must be string");
      assert.ok(p.status === 1 || p.status === 2, `I3: status must be 1 or 2, got ${p.status}`);
      if (p.page !== undefined) {
        assert.equal(item.path, `${cfg.PATH_PREFIX}_STATUS`, "I1: page only on STATUS");
        assert.equal(p.page, cfg.SERVICE_KEYPAD_PAGE, "I1: page must match SERVICE_KEYPAD_PAGE");
      }
    }
  }

  function checkPower(msg) {
    const out = msg.output;
    if (typeof out === "number") {
      assert.ok(Number.isSafeInteger(out) && out > 0, "I4: scalar output must be positive int");
    } else if (Array.isArray(out)) {
      assert.ok(out.length > 1, "I4: array output must have >1 items");
      for (const n of out) {
        assert.ok(Number.isSafeInteger(n) && n > 0, "I4: array output item must be positive int");
      }
    } else {
      assert.fail(`I4: unexpected output type ${typeof out}`);
    }
  }

  function checkTimerHygiene() {
    const st = nodeCtx.get("state");
    assert.equal(globalWrites, 0, "I7: zero global writes");
    assert.equal(flowAccess, 0, "I7: zero flow accesses");
    const liveIds = new Set();
    if (st.bannerHold && st.bannerHold.timer) liveIds.add(st.bannerHold.timer);
    if (st.cecCheck && st.cecCheck.timer) liveIds.add(st.cecCheck.timer);
    if (st.tickTimer && st.tickTimer.timer) liveIds.add(st.tickTimer.timer);
    const validOnline = globalNhd.online === true
      && typeof globalNhd.onlineSince === "number"
      && Number.isFinite(globalNhd.onlineSince)
      && globalNhd.onlineSince >= 0;
    if (!validOnline && st.tickTimer) {
      // Allowed only if state changed silently without a refresh/command yet
    }
    assert.equal(timers.size, liveIds.size, `I5: live timers ${timers.size} !== tracked ${liveIds.size}`);
    for (const id of timers.keys()) {
      assert.ok(liveIds.has(id), `I5: untracked timer ${id}`);
    }
  }

  function send(msg) {
    const po = events.on.length, pf = events.off.length, pb = events.feedbacks.length;
    compiledFunc(msg);
    for (let i = po; i < events.on.length; i++) checkPower(events.on[i]);
    for (let i = pf; i < events.off.length; i++) checkPower(events.off[i]);
    for (let i = pb; i < events.feedbacks.length; i++) checkFeedback(events.feedbacks[i]);
    checkTimerHygiene();
  }

  function setNhd(nhd) {
    globalNhd = clone(nhd);
  }

  function tick(ms) {
    const target = now + ms;
    while (true) {
      const next = [...timers.values()]
        .filter((t) => t.dueAt <= target)
        .sort((a, b) => a.dueAt - b.dueAt || a.id - b.id)[0];
      if (!next) break;
      now = next.dueAt;
      timers.delete(next.id);
      const po = events.on.length, pf = events.off.length, pb = events.feedbacks.length;
      next.cb();
      for (let i = po; i < events.on.length; i++) checkPower(events.on[i]);
      for (let i = pf; i < events.off.length; i++) checkPower(events.off[i]);
      for (let i = pb; i < events.feedbacks.length; i++) checkFeedback(events.feedbacks[i]);
      checkTimerHygiene();
    }
    now = target;
  }

  function fireTimerUnchecked(entry) {
    entry.cb();
    checkTimerHygiene();
  }

  function finalize() {
    compiledFinalize();
    assert.equal(timers.size, 0, `I5: ${timers.size} timers leaked after finalize`);
    const st = nodeCtx.get("state");
    assert.equal(st.bannerHold, null, "I5: bannerHold not null after finalize");
    assert.equal(st.cecCheck, null, "I5: cecCheck not null after finalize");
    assert.equal(st.tickTimer, null, "I5: tickTimer not null after finalize");
  }

  function getNow() {
    return now;
  }

  function state() {
    return nodeCtx.get("state");
  }

  function activeTimers() {
    return [...timers.values()];
  }

  function stateHash() {
    const st = nodeCtx.get("state");
    return JSON.stringify({
      bh: st.bannerHold ? [Boolean(st.bannerHold.timer), st.bannerHold.fired] : null,
      cc: st.cecCheck ? [st.cecCheck.dir, st.cecCheck.phase, st.cecCheck.unacked, Boolean(st.cecCheck.timer)] : null,
      tk: Boolean(st.tickTimer),
      sh: st.shown,
      g: globalNhd,
    });
  }

  function panel(suffix, event = "Push") {
    send({ path: `${cfg.PATH_PREFIX}_${suffix}`, websocket: { originalData: { event } } });
  }

  function refresh() {
    send({ topic: "nhd.refresh", payload: true });
  }

  return {
    send, setNhd, tick, fireTimerUnchecked, finalize, getNow, state,
    activeTimers, events, panel, refresh, stateHash,
  };
}

function baseNhd(overrides = {}) {
  return {
    online: true,
    onlineSince: 95000,
    endpoints: {
      outputs: { "1": "OUT1-Main", "2": "OUT2-Lounge", "3": "OUT3-Patio" },
    },
    displayPower: { out1: "on", out2: "on", out3: "on" },
    displayPowerAt: {},
    ...overrides,
  };
}

function findFb(fb, p) {
  return fb.find((i) => i.path === p)?.payload;
}

function runChecks(fnSource) {
  let checks = 0;

  // 1. Exact BANNER_HOLD_MS (1999 vs 2000) online & offline
  {
    const h = makeHarness(fnSource, { BANNER_HOLD_MS: 2000 });
    h.setNhd(baseNhd({ online: false, onlineSince: null }));
    h.refresh();
    h.panel("STATUS", "Push");
    h.tick(1999);
    assert.equal(h.events.pages.length, 0, "I1: must not emit page at 1999 ms");
    h.panel("STATUS", "Release");
    h.tick(3000);
    assert.equal(h.events.pages.length, 0, "I1: release cancels banner hold");

    h.panel("STATUS", "Push");
    h.tick(2000);
    assert.deepEqual(h.events.pages, [{ path: "NHD_HOME_STATUS", page: "P8" }], "I1: opens P8 offline");
    h.panel("STATUS", "Release");
    h.tick(3000);
    assert.equal(h.events.pages.length, 1, "I1: fires once per Push");
    h.finalize();
    checks++;
  }

  // 2. 15 s displayPowerAt echo check (never displayPower) & exact boundary 14999 vs 15000
  {
    const h = makeHarness(fnSource, { ACK_TIMEOUT_MS: 15000, TICK_MS: 1000 });
    const nhd = baseNhd({
      displayPower: { out1: "on", out2: "on", out3: "on" },
      displayPowerAt: { out1: 99999 }, // strictly before sentAt (100000)
    });
    h.setNhd(nhd);
    h.refresh();
    const sentAt = h.getNow();
    h.panel("DISP_ON", "Push");
    assert.deepEqual(h.events.on, [{ output: [1, 2, 3] }], "I4: sends to all decoders");
    assert.equal(findFb(h.events.feedbacks.at(-1), "NHD_HOME_DISP_ON").text2, "Waiting...");

    // Only out2 gets echo at >= sentAt
    h.setNhd({ ...nhd, displayPowerAt: { out1: sentAt - 1, out2: sentAt, out3: "bad" } });
    h.tick(14999);
    assert.equal(findFb(h.events.feedbacks.at(-1), "NHD_HOME_DISP_ON").text2, "Waiting...", "I2: must wait until 15 s");
    h.tick(1);
    assert.equal(findFb(h.events.feedbacks.at(-1), "NHD_HOME_DISP_ON").text2, "No ack: OUT1, OUT3", "I2: lists unacked decoders");
    assert.equal(findFb(h.events.feedbacks.at(-1), "NHD_HOME_DISP_ON").status, 1);
    h.finalize();
    checks++;
  }

  // 3. All acked -> status 2, superseding On with Off cancels On check
  {
    const h = makeHarness(fnSource, { ACK_TIMEOUT_MS: 15000 });
    const nhd = baseNhd();
    h.setNhd(nhd);
    h.refresh();
    h.panel("DISP_ON", "Push");
    h.tick(5000);
    const offSent = h.getNow();
    h.panel("DISP_OFF", "Push");
    assert.equal(findFb(h.events.feedbacks.at(-1), "NHD_HOME_DISP_ON").text2, "");
    h.setNhd({ ...nhd, displayPowerAt: { out1: offSent, out2: offSent, out3: offSent } });
    h.tick(15000);
    assert.equal(findFb(h.events.feedbacks.at(-1), "NHD_HOME_DISP_OFF").text2, "All acked");
    assert.equal(findFb(h.events.feedbacks.at(-1), "NHD_HOME_DISP_OFF").status, 2);
    h.finalize();
    checks++;
  }

  // 4. Shown snapshot guard (I6), 1970 epoch uptime (I3), offline suppression (I4), tick stop (I5)
  {
    const h = makeHarness(fnSource);
    h.setNhd(baseNhd({ onlineSince: 0 })); // 1970 epoch 0
    h.refresh();
    assert.equal(findFb(h.events.feedbacks.at(-1), "NHD_HOME_STATUS").text2, "Up 1:40", "I3: accepts 1970 epoch 0");

    // Silent add OUT4 -> Push redraws and does not emit
    h.setNhd(baseNhd({ endpoints: { outputs: { "1": "OUT1", "2": "OUT2", "3": "OUT3", "4": "OUT4" } } }));
    h.panel("DISP_ON", "Push");
    assert.equal(h.events.on.length, 0, "I6: silent output change redraws without sending");

    // Silent offline -> Push redraws and stops tick
    h.setNhd(baseNhd({ online: false, onlineSince: null }));
    h.panel("DISP_OFF", "Push");
    assert.equal(h.events.off.length, 0, "I4: offline suppresses send");
    // Already-drawn offline -> Push still suppresses send (direct I4 test)
    h.refresh();
    h.panel("DISP_OFF", "Push");
    assert.equal(h.events.off.length, 0, "I4: offline suppresses send after redraw");
    assert.equal(h.activeTimers().length, 0, "I5: zero timers offline");
    h.finalize();
    checks++;
  }

  // 5. Stale callback guard
  {
    const h = makeHarness(fnSource);
    h.setNhd(baseNhd({ online: false, onlineSince: null }));
    h.refresh();
    h.panel("STATUS", "Push");
    const stale = h.activeTimers()[0];
    h.panel("STATUS", "Release");
    h.fireTimerUnchecked(stale);
    assert.equal(h.events.pages.length, 0, "I1: stale banner callback ignored");
    h.finalize();
    checks++;
  }

  // 6. Bounded DFS
  let transitions = 0;
  const visited = new Map();
  function explore(actions, depth) {
    const h = makeHarness(fnSource, { BANNER_HOLD_MS: 2000, ACK_TIMEOUT_MS: 15000, TICK_MS: 1000 });
    h.setNhd(baseNhd());
    h.refresh();
    for (const a of actions) a(h);
    const key = h.stateHash();
    transitions++;
    if (depth >= 3) {
      visited.set(key, Math.min(visited.get(key) ?? Infinity, depth));
      h.finalize();
      return;
    }
    const prevDepth = visited.get(key);
    if (prevDepth !== undefined && prevDepth <= depth) {
      h.finalize();
      return;
    }
    visited.set(key, depth);
    const nexts = [
      (x) => x.panel("STATUS", "Push"),
      (x) => x.panel("STATUS", "Release"),
      (x) => x.panel("DISP_ON", "Push"),
      (x) => x.panel("DISP_OFF", "Push"),
      (x) => { x.setNhd(baseNhd({ online: false, onlineSince: null })); x.refresh(); },
      (x) => x.tick(2000),
      (x) => x.tick(15000),
    ];
    for (const a of nexts) explore([...actions, a], depth + 1);
    h.finalize();
  }
  explore([], 0);

  return { checks, transitions, states: visited.size };
}

if (!selfTest) {
  const res = runChecks(source);
  console.log(`PASS verify_nhd_home_ui: ${res.checks} boundary suites, ${res.transitions} DFS transitions across ${res.states} states`);
  process.exit(0);
}

const mutations = [
  ["I1: Release opens P8", 'if (event === "Release") {\n        cancelBannerHold();\n        return null;\n    }', 'if (event === "Release") { emitFeedback(null, { path: pathPrefix + "_STATUS", page: serviceKeypadPage }); cancelBannerHold(); return null; }'],
  ["I1: Banner hold skips online=false", 'if (suffix === "STATUS") {', 'if (suffix === "STATUS" && global.get(prefix).online === true) {'],
  ["I2: Infer ack from displayPower", 'return typeof t === "number" && Number.isFinite(t) && t >= sentAt;', 'return true;'],
  ["I2: Accept stale displayPowerAt < sentAt", 't >= sentAt', 't >= 0'],
  ["I2: Reject epoch 0 in isValidEpoch", 'return typeof value === "number" && Number.isFinite(value) && value >= 0;', 'return typeof value === "number" && Number.isFinite(value) && value > 1700000000000;'],
  ["I4: Allow send while offline", 'if (view.online !== true || view.outNums.length === 0) return null;', 'if (view.outNums.length === 0) return null;'],
  ["I5: Leak tickTimer offline", 'stopTickTimer();', '/* mutated */'],
  ["I5: Leak timers in finalize", 'if (state.bannerHold && state.bannerHold.timer) clearTimeout(state.bannerHold.timer);', '/* mutated */'],
  ["I6: Skip shown snapshot check", 'if (!state.shown || state.shown.online !== view.online || state.shown.outKey !== liveOutKey) {', 'if (false) {'],
  ["I7: Write global context", 'context.set("state", state);', 'context.set("state", state); global.set("x", 1);'],
];

const base = runChecks(source);
let caught = 0;
for (const [label, target, replacement] of mutations) {
  let mutated;
  if (source.func.includes(target)) {
    mutated = { ...source, func: source.func.replace(target, replacement) };
  } else if (source.finalize.includes(target)) {
    mutated = { ...source, finalize: source.finalize.replace(target, replacement) };
  } else {
    console.error(`STALE MUTATION: ${label}`);
    process.exit(1);
  }
  let failed = false;
  try {
    runChecks(mutated);
  } catch {
    failed = true;
  }
  if (!failed) {
    console.error(`MISSED MUTATION: ${label}`);
    process.exit(1);
  }
  caught++;
}
console.log(`PASS verify_nhd_home_ui --self-test: ${base.checks} suites, ${base.transitions} transitions, caught ${caught}/${mutations.length} mutations`);
