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
  : path.join(repoRoot, "components/nhd-service-ui.json");

const flow = JSON.parse(fs.readFileSync(componentPath, "utf8"));
const source = flow.find((n) => n.id === "avcomp_nsu_fn");
if (!source) {
  console.error(`FAIL: Node avcomp_nsu_fn not found in ${componentPath}`);
  process.exit(1);
}

const DEFAULT_CFG = {
  CAT_SLOTS: 5,
  TGT_SLOTS: 6,
  HOLD_MS: 3000,
  TICK_MS: 1000,
  PREFIX: "nhd",
  PATH_PREFIX: "NHD_SVC",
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
  const events = { reboots: [], feedbacks: [], statuses: [] };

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
    timers.set(id, { id, cb, dueAt: now + delay, cancelled: false });
    return id;
  }

  function vClearTimeout(id) {
    const entry = timers.get(id);
    if (entry) {
      entry.cancelled = true;
      timers.delete(id);
    }
  }

  const sandbox = {
    Date: VirtualDate,
    Math,
    Number,
    String,
    Boolean,
    Object,
    Array,
    Set,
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
        if (arr[0]) events.reboots.push(clone(arr[0]));
        if (arr[1]) events.feedbacks.push(clone(arr[1]));
      },
    },
    msg: {},
  };

  vm.createContext(sandbox);
  vm.runInContext(fnSource.initialize, sandbox);
  const compiledFunc = vm.runInContext(`(function(msg) {\n${fnSource.func}\n})`, sandbox);
  const compiledFinalize = vm.runInContext(`(function() {\n${fnSource.finalize}\n})`, sandbox);

  function checkFeedback(fb) {
    const expectedLen = 4 + cfg.CAT_SLOTS + cfg.TGT_SLOTS;
    assert.equal(fb.length, expectedLen, `I3: feedback length ${fb.length} !== ${expectedLen}`);
    for (const item of fb) {
      assert.equal(typeof item.path, "string", "I3: path must be string");
      const p = item.payload;
      assert.equal(typeof p.text1, "string", `I3: ${item.path} text1 must be string`);
      assert.equal(typeof p.text2, "string", `I3: ${item.path} text2 must be string`);
      assert.equal(typeof p.value, "string", `I3: ${item.path} value must be string`);
      assert.equal(typeof p.status, "number", `I3: ${item.path} status must be number`);
      assert.ok([1, 2, 3].includes(p.status), `I3: ${item.path} invalid status ${p.status}`);
      if (/_(PREV|NEXT)$/.test(item.path)) {
        assert.equal(p.text1, "", `I3: arrow ${item.path} text1 must be blank`);
        assert.match(p.text2, /^\d+\/\d+$/, `I3: arrow ${item.path} text2 must be p/n`);
        assert.ok(p.status === 1 || p.status === 2, `I3: arrow ${item.path} status must be 1 or 2`);
      } else if (p.status === 3) {
        assert.equal(p.text1, "", `I3: empty ${item.path} text1 must be blank`);
        assert.equal(p.text2, "", `I3: empty ${item.path} text2 must be blank`);
      }
    }
  }

  function checkReboot(msg) {
    const ep = msg.endpoint;
    if (typeof ep === "string") {
      assert.ok(
        ep === "controller" || /^in[1-9]\d*$/.test(ep) || /^out[1-9]\d*$/.test(ep) || /^group:.+$/.test(ep),
        `I4: invalid endpoint string ${ep}`,
      );
    } else if (Array.isArray(ep)) {
      assert.ok(ep.length > 0, "I4: empty endpoint array");
      assert.ok(!ep.includes("controller"), "I4: controller mixed into endpoint array");
      for (const x of ep) {
        assert.ok(/^in[1-9]\d*$|^out[1-9]\d*$/.test(x), `I4: invalid array endpoint ${x}`);
      }
    } else {
      assert.fail(`I4: unexpected endpoint type ${typeof ep}`);
    }
  }

  function checkTimerHygiene() {
    const st = nodeCtx.get("state");
    assert.ok(st && typeof st === "object", "I7: state must be object");
    assert.equal(globalWrites, 0, "I7: zero global writes");
    assert.equal(flowAccess, 0, "I7: zero flow accesses");
    const liveIds = new Set();
    for (const entry of Object.values(st.tgtHolds || {})) {
      if (entry && entry.timer) liveIds.add(entry.timer);
    }
    if (st.tickTimer && st.tickTimer.timer) liveIds.add(st.tickTimer.timer);
    if (Object.keys(st.rebootSince || {}).length === 0) {
      assert.equal(st.tickTimer, null, "I5: tickTimer must be null when rebootSince is empty");
    }
    assert.equal(timers.size, liveIds.size, `I5: live timers ${timers.size} !== tracked ${liveIds.size}`);
    for (const id of timers.keys()) {
      assert.ok(liveIds.has(id), `I5: untracked timer ${id}`);
    }
  }

  function send(msg) {
    const prevRb = events.reboots.length;
    const prevFb = events.feedbacks.length;
    compiledFunc(msg);
    for (let i = prevRb; i < events.reboots.length; i++) checkReboot(events.reboots[i]);
    for (let i = prevFb; i < events.feedbacks.length; i++) checkFeedback(events.feedbacks[i]);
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
      const prevRb = events.reboots.length;
      const prevFb = events.feedbacks.length;
      next.cb();
      for (let i = prevRb; i < events.reboots.length; i++) checkReboot(events.reboots[i]);
      for (let i = prevFb; i < events.feedbacks.length; i++) checkFeedback(events.feedbacks[i]);
      checkTimerHygiene();
    }
    now = target;
  }

  function fireTimerUnchecked(entry) {
    const prevRb = events.reboots.length;
    entry.cb();
    for (let i = prevRb; i < events.reboots.length; i++) checkReboot(events.reboots[i]);
    checkTimerHygiene();
  }

  function finalize() {
    compiledFinalize();
    assert.equal(timers.size, 0, `I5: ${timers.size} timers leaked after finalize`);
    const st = nodeCtx.get("state");
    assert.equal(Object.keys(st.tgtHolds).length, 0, "I5: tgtHolds not empty after finalize");
    assert.equal(st.tickTimer, null, "I5: tickTimer not null after finalize");
    assert.equal(Object.keys(st.rebootSince).length, 0, "I5: rebootSince not empty after finalize");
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
      c: st.category,
      cp: st.catPage,
      tp: st.tgtPage,
      h: Object.entries(st.tgtHolds).map(([s, e]) => [s, e.targetKey, Boolean(e.timer), e.fired]),
      r: Object.keys(st.rebootSince).sort(),
      tk: Boolean(st.tickTimer),
      sh: st.shown,
      g: globalNhd,
    });
  }

  function snapshot() {
    return {
      now,
      nextTimerId,
      timers: new Map([...timers.entries()].map(([k, v]) => [k, { ...v }])),
      nodeCtx: clone(nodeCtx.get("state")),
      globalNhd: clone(globalNhd),
      events: clone(events),
    };
  }

  function panel(suffix, event = "Push") {
    send({ path: `${cfg.PATH_PREFIX}_${suffix}`, websocket: { originalData: { event } } });
  }

  function refresh() {
    send({ topic: "nhd.refresh", payload: true });
  }

  return {
    send, setNhd, tick, fireTimerUnchecked, finalize, state, activeTimers,
    events, panel, refresh, stateHash, snapshot, cfg,
  };
}

function baseNhd(overrides = {}) {
  return {
    online: true,
    endpoints: {
      inputs: { "1": "IN1-Media", "2": "IN2-BYOD" },
      outputs: { "1": "OUT1-Main", "2": "OUT2-Lounge", "3": "OUT3-Patio" },
    },
    groups: {
      Lobby: ["out2", "out1"],
      Patio: ["out3"],
    },
    rebooting: {},
    ...overrides,
  };
}

function findFb(fb, path) {
  return fb.find((i) => i.path === path)?.payload;
}

function runChecks(fnSource) {
  let checks = 0;

  // 1. Exact HOLD_MS boundary (2999 vs 3000), tap never reboots, single fire per Push
  {
    const h = makeHarness(fnSource, { HOLD_MS: 3000 });
    h.setNhd(baseNhd());
    h.refresh();
    h.panel("TGT1", "Push");
    h.tick(2999);
    assert.equal(h.events.reboots.length, 0, "I1: must not reboot at 2999 ms");
    h.panel("TGT1", "Release");
    h.tick(5000);
    assert.equal(h.events.reboots.length, 0, "I1: release before HOLD_MS must never reboot");

    h.panel("TGT1", "Push");
    h.tick(3000);
    assert.equal(h.events.reboots.length, 1, "I1: must reboot at 3000 ms");
    assert.equal(h.events.reboots[0].endpoint, "controller", "I4: TGT1 is controller");
    assert.equal(Object.keys(h.state().rebootSince).length, 0, "I2: send must not set rebootSince");
    const lastFb = h.events.feedbacks.at(-1);
    assert.ok(!findFb(lastFb, "NHD_SVC_TGT1").text2.startsWith("Rebooting"), "I2: send must not show Rebooting");
    h.panel("TGT1", "Release");
    h.tick(5000);
    assert.equal(h.events.reboots.length, 1, "I1: must fire at most once per Push");
    h.finalize();
    checks++;
  }

  // 2. Controller reboot stays visible while offline; offline suppresses new reboots
  {
    const h = makeHarness(fnSource);
    h.setNhd(baseNhd({ online: false, rebooting: { controller: true } }));
    h.refresh();
    let fb = h.events.feedbacks.at(-1);
    assert.equal(findFb(fb, "NHD_SVC_TGT1").text2, "Rebooting 0:00", "I2: controller rebooting offline");
    assert.equal(findFb(fb, "NHD_SVC_TGT1").status, 2, "I2: controller rebooting status 2");
    h.tick(1000);
    fb = h.events.feedbacks.at(-1);
    assert.equal(findFb(fb, "NHD_SVC_TGT1").text2, "Rebooting 0:01", "I2: tick advances m:ss");
    h.tick(64000);
    fb = h.events.feedbacks.at(-1);
    assert.equal(findFb(fb, "NHD_SVC_TGT1").text2, "Rebooting 1:05", "I2: m:ss formats minutes");

    // Suppress new hold while offline/rebooting
    h.panel("TGT1", "Push");
    h.tick(4000);
    assert.equal(h.events.reboots.length, 0, "I1: no reboot while offline");

    // Non-controller reboot suppressed while offline
    h.setNhd(baseNhd({ online: false, rebooting: {} }));
    h.refresh();
    h.panel("CAT4", "Push");
    h.panel("TGT2", "Push");
    h.tick(4000);
    assert.equal(h.events.reboots.length, 0, "I1: no decoder reboot while offline");

    // Online state unknown (before the first Watchdog) never reboots
    const unknown = baseNhd({ rebooting: {} });
    delete unknown.online;
    h.setNhd(unknown);
    h.refresh();
    h.panel("CAT1", "Push");
    h.panel("TGT1", "Push");
    h.tick(4000);
    assert.equal(h.events.reboots.length, 0, "I1: no reboot while online state is unknown");
    h.finalize();
    checks++;
  }

  // 3. Silent group insertion / membership change before Push (I6 shown snapshot)
  {
    const h = makeHarness(fnSource);
    h.setNhd(baseNhd());
    h.refresh();
    h.panel("CAT5", "Push"); // Zones
    assert.equal(findFb(h.events.feedbacks.at(-1), "NHD_SVC_TGT2").text1, "Lobby");

    // Silently add Alpha before Lobby
    h.setNhd(baseNhd({ groups: { Alpha: ["out1"], Lobby: ["out2", "out1"], Patio: ["out3"] } }));
    h.panel("TGT2", "Push");
    assert.equal(findFb(h.events.feedbacks.at(-1), "NHD_SVC_TGT2").text1, "Alpha", "I6: redraws Alpha");
    h.tick(4000);
    assert.equal(h.events.reboots.length, 0, "I6: stale slot Push emits nothing");

    // Silently mutate Lobby membership while holding TGT3 (Lobby)
    h.panel("TGT3", "Push");
    h.tick(1000);
    h.setNhd(baseNhd({ groups: { Alpha: ["out1"], Lobby: ["out2"], Patio: ["out3"] } }));
    h.tick(3000);
    assert.equal(h.events.reboots.length, 0, "I6: silent membership change cancels hold");
    h.finalize();
    checks++;
  }

  // 4. Silent category change / shrink cancels active hold
  {
    const h = makeHarness(fnSource);
    h.setNhd(baseNhd());
    h.refresh();
    h.panel("CAT4", "Push"); // Decoders
    h.panel("TGT2", "Push"); // OUT1
    h.tick(1000);
    h.setNhd(baseNhd({ rebooting: { out1: true } }));
    h.tick(3000);
    assert.equal(h.events.reboots.length, 0, "I1: becoming rebooting cancels hold");
    h.setNhd(baseNhd({ rebooting: {} }));
    h.refresh();
    assert.equal(h.activeTimers().length, 0, "I5: zero timers when idle");
    h.finalize();
    checks++;
  }

  // 5. All categories have expected ADR 0025 order and non-empty All tiles first
  {
    const h = makeHarness(fnSource, { TGT_SLOTS: 2 });
    h.setNhd(baseNhd());
    h.refresh();
    const fb = h.events.feedbacks.at(-1);
    assert.deepEqual(
      [1, 2, 3, 4, 5].map((i) => findFb(fb, `NHD_SVC_CAT${i}`).text1),
      ["Controller", "All endpoints", "Encoders", "Decoders", "Zones"],
      "I4: exact 5 categories",
    );
    h.panel("CAT2", "Push"); // All endpoints
    assert.equal(findFb(h.events.feedbacks.at(-1), "NHD_SVC_TGT1").text1, "All endpoints");
    h.panel("TGT1", "Push");
    h.tick(3000);
    assert.deepEqual(h.events.reboots.at(-1).endpoint, ["in1", "in2", "out1", "out2", "out3"]);
    h.panel("TGT1", "Release");

    // Silent category shrink with paging clamps safely
    h.panel("CAT4", "Push");
    h.panel("TGT_NEXT", "Push");
    h.setNhd(baseNhd({ endpoints: { inputs: {}, outputs: { "1": "OUT1-Main" } }, groups: {} }));
    h.refresh();
    assert.equal(h.state().tgtPage, 0, "I4: tgtPage clamped to 0");
    h.finalize();
    checks++;
  }

  // 6. Stale queued hold callback does nothing after Release / replacement
  {
    const h = makeHarness(fnSource);
    h.setNhd(baseNhd());
    h.refresh();
    h.panel("TGT1", "Push");
    const staleTimer = h.activeTimers()[0];
    h.panel("TGT1", "Release");
    h.fireTimerUnchecked(staleTimer);
    assert.equal(h.events.reboots.length, 0, "I1: stale callback ignored");
    h.finalize();
    checks++;
  }

  // 7. Bounded DFS over category switching, paging, holds, releases, silent changes, and ticks
  let transitions = 0;
  const visited = new Map();

  function explore(pathActions, depth) {
    const h = makeHarness(fnSource, { TGT_SLOTS: 2, HOLD_MS: 3000, TICK_MS: 1000 });
    h.setNhd(baseNhd());
    h.refresh();
    for (const act of pathActions) act(h);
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
    const nextActions = [
      (x) => x.panel("CAT4", "Push"),
      (x) => x.panel("CAT5", "Push"),
      (x) => x.panel("TGT_NEXT", "Push"),
      (x) => x.panel("TGT1", "Push"),
      (x) => x.panel("TGT1", "Release"),
      (x) => x.panel("BACK", "Push"),
      (x) => { x.setNhd(baseNhd({ rebooting: { out1: true } })); x.refresh(); },
      (x) => { x.setNhd(baseNhd({ online: false, rebooting: { controller: true } })); x.refresh(); },
      (x) => x.tick(1000),
      (x) => x.tick(3000),
    ];
    for (const act of nextActions) {
      explore([...pathActions, act], depth + 1);
    }
    h.finalize();
  }
  explore([], 0);

  return { checks, transitions, states: visited.size };
}

if (!selfTest) {
  const res = runChecks(source);
  console.log(`PASS verify_nhd_service_ui: ${res.checks} boundary suites, ${res.transitions} DFS transitions across ${res.states} states`);
  process.exit(0);
}

const mutations = [
  ["I1: Release emits reboot (tap)", [['if (event === "Release") {', 'if (event === "Release") { emitFeedback({ endpoint: "controller" });']]],
  ["I1: Allow reboot while offline", [
    ['if (view.online !== true) return null;', '/* mutated */'],
    ['if (view.online !== true) return false;', '/* mutated */'],
    ['if (liveView.online !== true || state.category !== entry.category || state.tgtPage !== entry.tgtPage) return;', 'if (state.category !== entry.category || state.tgtPage !== entry.tgtPage) return;'],
  ]],
  ["I1: Allow hold on already-rebooting target", [
    ['if (!target || target.ids.length === 0 || isTargetRebooting(target, view.rebooting)) return null;', 'if (!target || target.ids.length === 0) return null;'],
    ['if (isTargetRebooting(target, view.rebooting)) return false;', '/* mutated */'],
    ['if (isTargetRebooting(liveTarget, liveView.rebooting)) return;', '/* mutated */'],
  ]],
  ["I2: Show Rebooting optimistically on send", [['emitFeedback({ endpoint: endpointPayload(liveTarget) });', 'emitFeedback({ endpoint: endpointPayload(liveTarget) }); state.rebootSince.controller = Date.now();']]],
  ["I2: Controller hides Rebooting while offline", [['if (target.kind === "controller" && rebooting.controller === true)', 'if (false)']]],
  ["I3: Arrow text1 non-blank", [['text1: "", text2, value: ""', 'text1: "Prev", text2, value: ""']]],
  ["I4: Category order corrupted", [['{ key: "encoders", label: "Encoders"', '{ key: "encoders", label: "Inputs"']]],
  ["I5: Leak tickTimer on clear", [['stopTickTimer();', '/* mutated */']]],
  ["I5: Leak timers in finalize", [['if (state.tickTimer && state.tickTimer.timer) clearTimeout(state.tickTimer.timer);', '/* mutated */']]],
  ["I6: Skip shown snapshot check on TGT Push", [['if (!state.shown || liveIds["TGT" + tgtSlot] !== shownIds["TGT" + tgtSlot]) {', 'if (false) {']]],
  ["I6: Skip hold targetKey check on expiry", [
    ['if (targetShownKey(target) !== entry.targetKey) return false;', '/* mutated */'],
    ['if (!liveTarget || targetShownKey(liveTarget) !== entry.targetKey || liveTarget.ids.length === 0) return;', 'if (!liveTarget || liveTarget.ids.length === 0) return;'],
  ]],
  ["I7: Write global context", [['context.set("state", state);', 'context.set("state", state); global.set("x", 1);']]],
];

const base = runChecks(source);
let caught = 0;
for (const [label, pairs] of mutations) {
  let func = source.func;
  let fin = source.finalize;
  for (const [target, replacement] of pairs) {
    if (func.includes(target)) {
      func = func.replace(target, replacement);
    } else if (fin.includes(target)) {
      fin = fin.replace(target, replacement);
    } else {
      console.error(`STALE MUTATION: ${label} (target not found: ${target})`);
      process.exit(1);
    }
  }
  const mutated = { ...source, func, finalize: fin };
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
console.log(`PASS verify_nhd_service_ui --self-test: ${base.checks} suites, ${base.transitions} transitions, caught ${caught}/${mutations.length} mutations`);
