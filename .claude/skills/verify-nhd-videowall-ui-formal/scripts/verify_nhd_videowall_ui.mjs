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
  : path.join(repoRoot, "components/nhd-videowall-ui.json");

const flow = JSON.parse(fs.readFileSync(componentPath, "utf8"));
const subflow = flow.find((n) => n.type === "subflow" && n.name === "nhd-videowall-ui");
const source = flow.find((n) => n.id === "avcomp_nvu_fn");
if (!source) {
  console.error(`FAIL: Node avcomp_nvu_fn not found in ${componentPath}`);
  process.exit(1);
}

const DEFAULT_CFG = {
  WALL_SLOTS: 2,
  SCENE_SLOTS: 2,
  IN_SLOTS: 2,
  TARGET_SLOTS: 2,
  CLEAR_HOLD_MS: 800,
  EXPECT_TIMEOUT_MS: 8000,
  PREFIX: "nhd",
  PATH_PREFIX: "NHD_VW",
  WALLS_PAGE: "P4",
  SCENES_PAGE: "P5",
  ROUTE_PAGE: "P6",
};

function clone(v) {
  return v === undefined ? undefined : structuredClone(v);
}

function sortedNumericKeys(obj) {
  if (!obj || typeof obj !== "object") return [];
  const list = Array.isArray(obj) ? obj : Object.keys(obj);
  return list
    .map(Number)
    .filter((n) => Number.isSafeInteger(n) && n > 0)
    .sort((a, b) => a - b);
}

function parseRouteInput(raw) {
  if (typeof raw === "string") {
    const m = /^in([1-9]\d*)$/i.exec(raw);
    return m ? Number(m[1]) : null;
  }
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return raw;
  return null;
}

function activeSceneOf(vw) {
  return vw && vw.active && vw.active.type === "scene" && vw.active.name ? vw.active.name : null;
}

function asObject(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

function createHarness(fnNode, cfgOverrides = {}, initialNhd = {}) {
  const cfg = { ...DEFAULT_CFG, ...cfgOverrides };
  const store = new Map();
  let nhd = clone(initialNhd);
  let now = 0;
  let nextTimerId = 1;
  const timers = new Map(); // id -> { id, fn, delay, due, cancelled, fired }
  let sent = [];
  let statuses = [];
  let globalWrites = 0;

  const context = {
    get: (k) => store.get(k),
    set: (k, v) => store.set(k, v),
  };
  const global = {
    get: (k) => (k === cfg.PREFIX ? clone(nhd) : undefined),
    set: () => {
      globalWrites++;
      throw new Error("nhd-videowall-ui must never write global context");
    },
  };
  const env = { get: (k) => cfg[k] };
  const node = {
    send: (arr) => sent.push(arr),
    status: (s) => statuses.push(s),
  };

  const sandbox = vm.createContext({
    context,
    global,
    env,
    node,
    setTimeout: (fn, delay) => {
      const id = nextTimerId++;
      const ms = Number(delay) || 0;
      timers.set(id, { id, fn, delay: ms, due: now + ms, cancelled: false, fired: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = timers.get(id);
      if (t) t.cancelled = true;
    },
  });

  const initFn = vm.compileFunction(fnNode.initialize, [], { parsingContext: sandbox });
  const runMsg = vm.compileFunction(fnNode.func, ["msg"], { parsingContext: sandbox });
  const runFin = vm.compileFunction(fnNode.finalize, [], { parsingContext: sandbox });

  initFn();

  function drainOutput() {
    const out = { scene: [], lscreen: [], route: [], clear: [], feedback: [], statusMsg: [], statuses };
    for (const arr of sent) {
      if (!Array.isArray(arr)) continue;
      if (arr[0]) out.scene.push(arr[0]);
      if (arr[1]) out.lscreen.push(arr[1]);
      if (arr[2]) out.route.push(arr[2]);
      if (arr[3]) out.clear.push(arr[3]);
      if (arr[4]) out.feedback.push(arr[4]);
      if (arr[5]) out.statusMsg.push(arr[5]);
    }
    sent = [];
    statuses = [];
    return out;
  }

  return {
    cfg,
    getNow: () => now,
    getNhd: () => nhd,
    setNhd: (next) => {
      nhd = clone(next);
    },
    getState: () => store.get("state"),
    getStoreKeys: () => [...store.keys()],
    getGlobalWrites: () => globalWrites,
    activeTimers: () => [...timers.values()].filter((t) => !t.cancelled && !t.fired),
    sendMsg(msg) {
      sent = [];
      statuses = [];
      runMsg(msg);
      return drainOutput();
    },
    sendPanel(suffix, event = "Push", prefixOverride = null) {
      const p = (prefixOverride ?? cfg.PATH_PREFIX) + "_" + suffix;
      return this.sendMsg({
        path: p,
        payload: JSON.stringify({ path: p, event, type: "Button", value: "" }),
        websocket: { originalData: { path: p, event, type: "Button", value: "" } },
      });
    },
    sendRefresh(topic = "refresh") {
      return this.sendMsg({ topic, payload: true });
    },
    fireTimer(id) {
      sent = [];
      statuses = [];
      const t = timers.get(id);
      if (!t || t.cancelled || t.fired) return drainOutput();
      t.fired = true;
      if (t.due > now) now = t.due;
      t.fn();
      return drainOutput();
    },
    fireTimerUnchecked(id) {
      sent = [];
      statuses = [];
      const t = timers.get(id);
      if (!t) return drainOutput();
      t.fn();
      return drainOutput();
    },
    tick(ms) {
      now += ms;
      const merged = { scene: [], lscreen: [], route: [], clear: [], feedback: [], statusMsg: [], statuses: [] };
      const due = [...timers.values()]
        .filter((t) => !t.cancelled && !t.fired && t.due <= now)
        .sort((a, b) => a.due - b.due || a.id - b.id);
      for (const t of due) {
        if (t.cancelled || t.fired) continue;
        t.fired = true;
        sent = [];
        statuses = [];
        t.fn();
        const o = drainOutput();
        merged.scene.push(...o.scene);
        merged.lscreen.push(...o.lscreen);
        merged.route.push(...o.route);
        merged.clear.push(...o.clear);
        merged.feedback.push(...o.feedback);
        merged.statusMsg.push(...o.statusMsg);
        merged.statuses.push(...o.statuses);
      }
      return merged;
    },
    finalize() {
      sent = [];
      statuses = [];
      runFin();
      return drainOutput();
    },
    timerDescriptor(t) {
      const s = store.get("state");
      if (!s) return "orphan";
      if (s.pendingScene && s.pendingScene.timer === t.id) return `pScene:${s.pendingScene.wall}=${s.pendingScene.expected}`;
      for (const [k, v] of Object.entries(s.pendingLscreens || {})) {
        if (v && v.timer === t.id) return `pLs:${k}=${v.expected}`;
      }
      for (const [k, v] of Object.entries(s.pendingRoutes || {})) {
        if (v && v.timer === t.id) return `pRt:${k}=${v.expected}`;
      }
      for (const [k, v] of Object.entries(s.holds || {})) {
        if (v && v.timer === t.id) return `hold:${k}:out${v.outNum}`;
      }
      return "orphan";
    },
    stateKey() {
      const s = store.get("state") || {};
      const holds = {};
      for (const [k, v] of Object.entries(s.holds || {})) {
        holds[k] = { outNum: v.outNum, fired: v.fired, hasTimer: Boolean(v.timer) };
      }
      const pLs = {};
      for (const [k, v] of Object.entries(s.pendingLscreens || {}).sort()) {
        pLs[k] = v.expected;
      }
      const pRt = {};
      for (const [k, v] of Object.entries(s.pendingRoutes || {}).sort()) {
        pRt[k] = v.expected;
      }
      const pSc = s.pendingScene ? `${s.pendingScene.wall}=${s.pendingScene.expected}` : null;
      return JSON.stringify({
        s: [s.selectedWall, s.wallPage, s.scenePage, s.inPage, s.targetPage, s.selectedInput, s.selectedScene, pSc, pLs, pRt, holds],
        n: nhd,
      });
    },
  };
}

function expectedViewFor(nhd, state, cfg) {
  const videowalls = asObject(nhd.videowalls);
  const inputs = (nhd.endpoints && nhd.endpoints.inputs) || {};
  const videoRoutes = (nhd.routes && nhd.routes.video) || {};
  const online = nhd.online;
  const walls = Object.keys(videowalls).sort();
  const inKeys = sortedNumericKeys(inputs);
  const currentWall = state.selectedWall;
  const vw = currentWall ? asObject(videowalls[currentWall]) : {};
  const scenes = Array.isArray(vw.scenes) ? vw.scenes : [];
  const hasPendingScene = online !== false && state.pendingScene && state.pendingScene.wall === currentWall;
  const activeScene = hasPendingScene
    ? state.pendingScene.expected
    : (activeSceneOf(vw) || state.selectedScene || null);

  const lscreenTargets = [];
  const displayTargets = [];
  const covered = new Set();
  if (currentWall && activeScene) {
    const lscreens = asObject(vw.lscreens);
    const lscreenOutputs = asObject(vw.lscreenOutputs);
    const lsKeys = Object.keys(lscreens).filter((k) => k.startsWith(activeScene + "_")).sort();
    for (const key of lsKeys) {
      for (const n of sortedNumericKeys(lscreenOutputs[key])) covered.add(n);
      lscreenTargets.push({ key, lscreen: key.slice(activeScene.length + 1), rawSrc: lscreens[key] });
    }
    let displayKeys = sortedNumericKeys(vw.outputs);
    if (displayKeys.length === 0 && walls.length === 1) {
      displayKeys = sortedNumericKeys(nhd.videowallOutputs);
    }
    for (const num of displayKeys) {
      if (covered.has(num)) continue;
      displayTargets.push({ outNum: num, rawSrc: videoRoutes["out" + num] });
    }
  }
  const targets = [
    ...lscreenTargets.map((t) => ({ mode: "lscreen", ...t })),
    ...displayTargets.map((t) => ({ mode: "display", ...t })),
  ];
  return { videowalls, walls, inputs, inKeys, online, currentWall, vw, scenes, activeScene, covered, targets };
}

function checkFeedback(fbArr, h, expectedNav, label) {
  const cfg = h.cfg;
  const s = h.getState();
  const nhd = h.getNhd();
  const v = expectedViewFor(nhd, s, cfg);
  const pfx = cfg.PATH_PREFIX + "_";
  const byPath = new Map();

  for (const item of fbArr) {
    assert.ok(item && typeof item.path === "string" && item.path.startsWith(pfx), `${label}: bad fb path ${JSON.stringify(item)}`);
    assert.ok(!byPath.has(item.path), `${label}: duplicate fb path ${item.path}`);
    const p = item.payload;
    assert.ok(p && typeof p === "object", `${label}: missing payload for ${item.path}`);
    for (const field of ["status", "text1", "text2", "value"]) {
      assert.ok(Object.hasOwn(p, field), `${label}: missing field ${field} on ${item.path}`);
    }
    assert.equal(typeof p.text1, "string", `${label}: text1 not string on ${item.path}`);
    assert.equal(typeof p.text2, "string", `${label}: text2 not string on ${item.path}`);
    assert.equal(typeof p.value, "string", `${label}: value not string on ${item.path}`);
    if (Object.hasOwn(p, "page")) {
      assert.ok(expectedNav && expectedNav.path === item.path && expectedNav.page === p.page,
        `${label}: unexpected page nav on ${item.path}: ${JSON.stringify(p.page)} (expected ${JSON.stringify(expectedNav)})`);
    }
    byPath.set(item.path, p);
  }
  if (expectedNav) {
    const target = byPath.get(expectedNav.path);
    assert.ok(target && target.page === expectedNav.page,
      `${label}: missing expected page nav ${JSON.stringify(expectedNav)}`);
  }

  const arrowChecks = [
    ["W_PREV", "W_NEXT", s.wallPage, Math.max(1, Math.ceil(v.walls.length / cfg.WALL_SLOTS))],
    ["SC_PREV", "SC_NEXT", s.scenePage, Math.max(1, Math.ceil(v.scenes.length / cfg.SCENE_SLOTS))],
    ["IN_UP", "IN_DN", s.inPage, Math.max(1, Math.ceil(v.inKeys.length / cfg.IN_SLOTS))],
    ["TG_PREV", "TG_NEXT", s.targetPage, Math.max(1, Math.ceil(v.targets.length / cfg.TARGET_SLOTS))],
  ];
  for (const [prev, next, page, pages] of arrowChecks) {
    assert.ok(page >= 0 && page < pages, `${label}: page ${page} out of [0,${pages - 1}] for ${prev}`);
    const pp = byPath.get(pfx + prev);
    const np = byPath.get(pfx + next);
    assert.ok(pp && np, `${label}: missing arrow pair ${prev}/${next}`);
    assert.equal(pp.text1, "", `${label}: ${prev} text1 must be blank`);
    assert.equal(np.text1, "", `${label}: ${next} text1 must be blank`);
    assert.equal(pp.text2, `${page + 1}/${pages}`, `${label}: ${prev} text2 wrong`);
    assert.equal(np.text2, `${page + 1}/${pages}`, `${label}: ${next} text2 wrong`);
    assert.ok(pp.status === 1 || pp.status === 2, `${label}: ${prev} status ${pp.status} not in {1,2}`);
    assert.ok(np.status === 1 || np.status === 2, `${label}: ${next} status ${np.status} not in {1,2}`);
    assert.equal(pp.status, page > 0 ? 1 : 2, `${label}: ${prev} enabled/disabled status wrong`);
    assert.equal(np.status, page < pages - 1 ? 1 : 2, `${label}: ${next} enabled/disabled status wrong`);
  }

  // I3 + I4: wall cards
  for (let slot = 1; slot <= cfg.WALL_SLOTS; slot++) {
    const p = byPath.get(pfx + "W" + slot);
    assert.ok(p, `${label}: missing W${slot}`);
    assert.ok([1, 2, 3].includes(p.status), `${label}: W${slot} invalid status ${p.status}`);
    const wall = v.walls[s.wallPage * cfg.WALL_SLOTS + (slot - 1)];
    if (wall === undefined) {
      assert.equal(p.status, 3, `${label}: empty W${slot} must be status 3`);
      assert.equal(p.text1, "", `${label}: empty W${slot} text1 must be blank`);
      assert.equal(p.text2, "", `${label}: empty W${slot} text2 must be blank`);
    } else {
      assert.ok(v.walls.includes(p.text1), `${label}: W${slot} phantom wall ${p.text1}`);
      assert.equal(p.text1, wall, `${label}: W${slot} mismatch`);
      assert.equal(p.status, wall === v.currentWall ? 2 : 1, `${label}: W${slot} selection status`);
    }
  }

  // I3 + I4: scene cards
  for (let slot = 1; slot <= cfg.SCENE_SLOTS; slot++) {
    const p = byPath.get(pfx + "SC" + slot);
    assert.ok(p, `${label}: missing SC${slot}`);
    assert.ok([1, 2, 3].includes(p.status), `${label}: SC${slot} invalid status ${p.status}`);
    const scene = v.scenes[s.scenePage * cfg.SCENE_SLOTS + (slot - 1)];
    if (scene === undefined) {
      assert.equal(p.status, 3, `${label}: empty SC${slot} must be status 3`);
      assert.equal(p.text1, "", `${label}: empty SC${slot} text1 must be blank`);
    } else {
      assert.ok(v.scenes.includes(p.text1), `${label}: SC${slot} phantom scene ${p.text1}`);
      assert.equal(p.text1, scene, `${label}: SC${slot} mismatch`);
      assert.equal(p.status, v.online !== false && scene === v.activeScene ? 2 : 1, `${label}: SC${slot} active status`);
    }
  }

  // I3 + I4: input cards
  for (let slot = 1; slot <= cfg.IN_SLOTS; slot++) {
    const p = byPath.get(pfx + "IN" + slot);
    assert.ok(p, `${label}: missing IN${slot}`);
    assert.ok([1, 2, 3].includes(p.status), `${label}: IN${slot} invalid status ${p.status}`);
    const num = v.inKeys[s.inPage * cfg.IN_SLOTS + (slot - 1)];
    if (num === undefined) {
      assert.equal(p.status, 3, `${label}: empty IN${slot} must be status 3`);
      assert.equal(p.text1, "", `${label}: empty IN${slot} text1 must be blank`);
    } else {
      assert.equal(p.text2, "IN" + num, `${label}: IN${slot} text2 mismatch`);
      assert.equal(p.status, v.online !== false && num === s.selectedInput ? 2 : 1, `${label}: IN${slot} selection status`);
    }
  }

  // I3 + I4 + I7: target cards
  for (let slot = 1; slot <= cfg.TARGET_SLOTS; slot++) {
    const p = byPath.get(pfx + "TG" + slot);
    assert.ok(p, `${label}: missing TG${slot}`);
    assert.ok([1, 2, 3].includes(p.status), `${label}: TG${slot} invalid status ${p.status}`);
    const t = v.targets[s.targetPage * cfg.TARGET_SLOTS + (slot - 1)];
    if (t === undefined) {
      assert.equal(p.status, 3, `${label}: empty TG${slot} must be status 3`);
      assert.equal(p.text1, "", `${label}: empty TG${slot} text1 must be blank`);
    } else {
      assert.ok(p.status === 1 || p.status === 2, `${label}: non-empty TG${slot} status ${p.status}`);
      if (v.online === false) {
        assert.equal(p.status, 1, `${label}: offline TG${slot} must not highlight`);
        assert.equal(p.text2, "Offline", `${label}: offline TG${slot} must show Offline`);
      }
      if (t.mode === "display") {
        assert.ok(!v.covered.has(t.outNum), `${label}: covered decoder ${t.outNum} leaked into display targets`);
      }
    }
  }
  assert.equal(byPath.size, 8 + cfg.WALL_SLOTS + cfg.SCENE_SLOTS + cfg.IN_SLOTS + cfg.TARGET_SLOTS,
    `${label}: unexpected feedback count ${byPath.size}`);
}

function checkStateInvariants(h, label) {
  // I8: single context key, zero global writes
  const keys = h.getStoreKeys();
  assert.deepEqual(keys, ["state"], `${label}: context keys must be ["state"], got ${JSON.stringify(keys)}`);
  assert.equal(h.getGlobalWrites(), 0, `${label}: wrote to global context`);

  // I5: exact 1:1 correspondence between active timers and state entries
  const s = h.getState();
  const active = h.activeTimers();
  const expectedTimerIds = new Set();
  if (s.pendingScene) {
    assert.ok(s.pendingScene.timer, `${label}: pendingScene missing timer`);
    expectedTimerIds.add(s.pendingScene.timer);
  }
  for (const [k, entry] of Object.entries(s.pendingLscreens || {})) {
    assert.ok(entry && entry.timer, `${label}: pendingLscreen ${k} missing timer`);
    expectedTimerIds.add(entry.timer);
  }
  for (const [k, entry] of Object.entries(s.pendingRoutes || {})) {
    assert.ok(entry && entry.timer, `${label}: pendingRoute ${k} missing timer`);
    expectedTimerIds.add(entry.timer);
  }
  for (const [slot, entry] of Object.entries(s.holds || {})) {
    if (!entry.fired) {
      assert.ok(entry.timer, `${label}: unfired hold ${slot} missing timer`);
      expectedTimerIds.add(entry.timer);
    } else {
      assert.equal(entry.timer, null, `${label}: fired hold ${slot} still has timer`);
    }
  }
  const activeIds = new Set(active.map((t) => t.id));
  assert.equal(activeIds.size, expectedTimerIds.size,
    `${label}: active timers (${activeIds.size}) != state entries (${expectedTimerIds.size}); active=${[...activeIds].map((id) => `${id}:${h.timerDescriptor({ id })}`)}`);
  for (const id of expectedTimerIds) {
    assert.ok(activeIds.has(id), `${label}: state references inactive timer ${id}`);
  }
  for (const t of active) {
    assert.notEqual(h.timerDescriptor(t), "orphan", `${label}: leaked orphan timer ${t.id}`);
  }

  // I4: page bounds
  const v = expectedViewFor(h.getNhd(), s, h.cfg);
  assert.ok(s.wallPage >= 0 && s.wallPage < Math.max(1, Math.ceil(v.walls.length / h.cfg.WALL_SLOTS)), `${label}: wallPage OOB`);
  assert.ok(s.scenePage >= 0 && s.scenePage < Math.max(1, Math.ceil(v.scenes.length / h.cfg.SCENE_SLOTS)), `${label}: scenePage OOB`);
  assert.ok(s.inPage >= 0 && s.inPage < Math.max(1, Math.ceil(v.inKeys.length / h.cfg.IN_SLOTS)), `${label}: inPage OOB`);
  assert.ok(s.targetPage >= 0 && s.targetPage < Math.max(1, Math.ceil(v.targets.length / h.cfg.TARGET_SLOTS)), `${label}: targetPage OOB`);
}

function checkOutputs(out, h, expectedNav, label) {
  for (const fb of out.feedback) {
    checkFeedback(fb, h, expectedNav, label);
  }
  const v = expectedViewFor(h.getNhd(), h.getState(), h.cfg);
  for (const msg of out.route) {
    assert.ok(Number.isSafeInteger(msg.input) && msg.input > 0 && v.inKeys.includes(msg.input),
      `${label}: invalid route input ${JSON.stringify(msg)}`);
    assert.equal(msg.stream, "all", `${label}: route stream must be "all"`);
  }
  for (const msg of out.lscreen) {
    assert.ok(Number.isSafeInteger(msg.input) && msg.input > 0 && v.inKeys.includes(msg.input),
      `${label}: invalid lscreen input ${JSON.stringify(msg)}`);
  }
  for (const msg of out.clear) {
    assert.equal(msg.stream, "all", `${label}: clear stream must be "all"`);
  }
}

function checkIdleAfterFinalize(h, label) {
  h.finalize();
  assert.equal(h.activeTimers().length, 0, `${label}: finalize left ${h.activeTimers().length} active timer(s)`);
  const s = h.getState();
  assert.equal(s.pendingScene, null, `${label}: finalize left pendingScene`);
  assert.equal(Object.keys(s.pendingLscreens || {}).length, 0, `${label}: finalize left pendingLscreens`);
  assert.equal(Object.keys(s.pendingRoutes || {}).length, 0, `${label}: finalize left pendingRoutes`);
  assert.equal(Object.keys(s.holds || {}).length, 0, `${label}: finalize left holds`);
}

// ---------- Suite 1: Exhaustive hold / tap / clear / timeout / page interleavings ----------
function splitWorld(routeMap = {}) {
  return {
    online: true,
    endpoints: {
      inputs: { "1": "IN1-Media", "2": "IN2-Laptop" },
      outputs: { "1": "OUT1-TL", "2": "OUT2-TR", "3": "OUT3-BL" },
    },
    routes: { video: { ...routeMap } },
    videowalls: {
      Main: {
        scenes: ["Split"],
        active: { type: "scene", name: "Split" },
        lscreens: {},
        outputs: { "1": true, "2": true, "3": true },
        lscreenOutputs: {},
      },
    },
  };
}

function runSuiteHoldInterleavings(fnNode, maxDepth = 5) {
  let transitions = 0;
  let statesVisited = 0;
  const visited = new Set();

  function stepActions(h) {
    const acts = [
      { type: "panel", suffix: "TG1", event: "Push" },
      { type: "panel", suffix: "TG1", event: "Release" },
      { type: "panel", suffix: "TG2", event: "Push" },
      { type: "panel", suffix: "TG_NEXT", event: "Push" },
      { type: "panel", suffix: "TG_PREV", event: "Push" },
      { type: "panel", suffix: "IN2", event: "Push" },
      { type: "refresh", routes: { out1: "in1" } },
      { type: "refresh", routes: { out1: "in2" } },
      { type: "refresh", routes: { out1: "null" } },
    ];
    for (const t of h.activeTimers()) {
      acts.push({ type: "timer", desc: h.timerDescriptor(t), id: t.id });
    }
    return acts;
  }

  function applyStep(h, act, label, tracker) {
    const sBefore = h.getState();
    const holdsBefore = clone(sBefore.holds);
    const pRtBefore = clone(sBefore.pendingRoutes);
    const pScBefore = sBefore.pendingScene ? { wall: sBefore.pendingScene.wall, expected: sBefore.pendingScene.expected } : null;
    const prevTimers = new Map(h.activeTimers().map((t) => [t.id, h.timerDescriptor(t)]));
    let out;

    if (act.type === "panel") {
      out = h.sendPanel(act.suffix, act.event);
      if (act.suffix === "TG1" && act.event === "Push") {
        const t = expectedViewFor(h.getNhd(), h.getState(), h.cfg).targets[h.getState().targetPage * h.cfg.TARGET_SLOTS];
        if (t && t.mode === "display") tracker.hold[1] = { outNum: t.outNum, cleared: false, routed: false };
      }
      if (act.suffix === "TG1" && act.event === "Release") {
        const rec = tracker.hold[1];
        delete tracker.hold[1];
        if (rec && rec.cleared) {
          assert.equal(out.route.length, 0, `${label}: I2 violated — Release after hold-to-clear also emitted route`);
        }
        if (out.route.length > 0) {
          assert.equal(out.clear.length, 0, `${label}: I2 violated — single Release emitted both route and clear`);
          const r = out.route[0];
          assert.equal(h.getState().pendingRoutes[String(r.output)]?.expected, r.input,
            `${label}: I1 violated — route did not set pendingRoute`);
        }
      }
      if ((act.suffix === "TG_NEXT" || act.suffix === "TG_PREV") && out.feedback.length > 0) {
        // If page actually changed, holds must be gone
        if (h.getState().targetPage !== tracker.lastTargetPage) {
          assert.equal(Object.keys(h.getState().holds).length, 0, `${label}: I2 violated — target page change left hold active`);
          tracker.hold = {};
        }
      }
      tracker.lastTargetPage = h.getState().targetPage;
      checkOutputs(out, h, null, label);
    } else if (act.type === "refresh") {
      const next = splitWorld(act.routes);
      h.setNhd(next);
      out = h.sendRefresh("nhd.routes");
      // I1: every pending route whose device value matches must be cleared
      for (const [k, entry] of Object.entries(pRtBefore || {})) {
        if (parseRouteInput(act.routes["out" + k]) === entry.expected) {
          assert.equal(h.getState().pendingRoutes[k], undefined,
            `${label}: I1 violated — matching route out${k}=${act.routes["out" + k]} did not clear pendingRoute`);
        } else {
          assert.ok(h.getState().pendingRoutes[k],
            `${label}: I1 violated — differing route out${k}=${act.routes["out" + k]} prematurely cleared pendingRoute`);
        }
      }
      checkOutputs(out, h, null, label);
    } else if (act.type === "timer") {
      const desc = prevTimers.get(act.id);
      out = h.fireTimer(act.id);
      if (desc?.startsWith("hold:")) {
        const slot = Number(desc.split(":")[1]);
        assert.equal(out.clear.length, 1, `${label}: I2 violated — hold timer did not emit exactly 1 clear`);
        assert.equal(out.route.length, 0, `${label}: I2 violated — hold timer emitted route`);
        if (tracker.hold[slot]) {
          assert.equal(tracker.hold[slot].cleared, false, `${label}: I2 violated — hold fired twice`);
          tracker.hold[slot].cleared = true;
        }
        const outNum = out.clear[0].output;
        assert.equal(h.getState().pendingRoutes[String(outNum)]?.expected, null,
          `${label}: I1 violated — hold clear did not set pendingRoute=null`);
      } else if (desc?.startsWith("pRt:")) {
        const key = desc.slice(4).split("=")[0];
        assert.equal(h.getState().pendingRoutes[key], undefined,
          `${label}: I1 violated — pendingRoute timeout did not clear pendingRoutes[${key}]`);
        assert.equal(out.feedback.length, 1, `${label}: I1 violated — pendingRoute timeout did not emit feedback`);
      } else if (desc?.startsWith("pScene:")) {
        assert.equal(h.getState().pendingScene, null, `${label}: I1 violated — pendingScene timeout did not clear pendingScene`);
        if (pScBefore && h.getState().selectedWall === pScBefore.wall && h.getState().selectedScene === pScBefore.expected) {
          assert.fail(`${label}: I1 violated — pendingScene timeout left selectedScene set`);
        }
      }
      checkOutputs(out, h, null, label);
    }
    checkStateInvariants(h, label);
    return holdsBefore;
  }

  function replayAndRun(trace) {
    const h = createHarness(fnNode, { TARGET_SLOTS: 2 }, splitWorld({ out1: "null" }));
    h.sendRefresh();
    const tracker = { hold: {}, lastTargetPage: h.getState().targetPage };
    for (let i = 0; i < trace.length; i++) {
      applyStep(h, trace[i], `hold-trace[${i}] ${JSON.stringify(trace[i])}`, tracker);
    }
    return h;
  }

  function dfs(trace, depth) {
    const h = replayAndRun(trace);
    const key = h.stateKey();
    const skey = `${depth}:${key}`;
    if (visited.has(skey)) return;
    visited.add(skey);
    statesVisited++;
    if (depth === 0) checkIdleAfterFinalize(h, `hold-finalize trace=${JSON.stringify(trace)}`);
    if (depth >= maxDepth) {
      checkIdleAfterFinalize(h, `hold-finalize-max trace=${JSON.stringify(trace)}`);
      return;
    }
    for (const act of stepActions(h)) {
      transitions++;
      const nextTrace = [...trace, act];
      if (transitions % 250 === 0) {
        const h2 = replayAndRun(nextTrace);
        checkIdleAfterFinalize(h2, `hold-finalize-mid`);
      }
      dfs(nextTrace, depth + 1);
    }
  }

  // BFS-style shallow check on every single reachable state up to maxDepth
  dfs([], 0);
  // Also run a dedicated all-state finalize check on the exact sequence reaching idle
  const idle = replayAndRun([
    { type: "panel", suffix: "TG1", event: "Push" },
    { type: "panel", suffix: "TG1", event: "Release" },
    { type: "refresh", routes: { out1: "in1" } },
  ]);
  assert.equal(idle.activeTimers().length, 0, "I5: confirmed route left timer running");
  return { transitions, statesVisited };
}

// ---------- Suite 2: Exhaustive scene / wall / already-active / timeout interleavings ----------
function multiWallWorld(mainActive = { type: "scene", name: "Split" }, scenes = ["Combined", "Split", "Hybrid"]) {
  return {
    online: true,
    endpoints: {
      inputs: { "1": "IN1-Media", "2": "IN2-Laptop" },
      outputs: { "1": "OUT1-TL", "2": "OUT2-TR", "3": "OUT3-BL", "4": "OUT4-BR", "5": "OUT5-Lobby" },
    },
    routes: { video: { out1: "in1", out2: "in1", out3: "in2", out4: "null" } },
    videowalls: {
      Lobby: {
        scenes: ["Welcome"],
        active: { type: "scene", name: "Welcome" },
        lscreens: { Welcome_Main: "in2" },
        outputs: { "5": true },
        lscreenOutputs: { Welcome_Main: { "5": true } },
      },
      Main: {
        scenes,
        active: mainActive,
        lscreens: { Combined_Full: "in1", Hybrid_Top: "in2" },
        outputs: { "1": true, "2": true, "3": true, "4": true },
        lscreenOutputs: { Combined_Full: { "1": true, "2": true, "3": true, "4": true }, Hybrid_Top: { "1": true, "2": true } },
      },
    },
  };
}

function runSuiteSceneInterleavings(fnNode, maxDepth = 4) {
  let transitions = 0;
  let statesVisited = 0;
  const visited = new Set();

  function replay(trace) {
    const h = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 2 }, multiWallWorld());
    h.sendRefresh();
    h.sendPanel("W2", "Push"); // start on MainWall (3 scenes, active Split)
    for (let i = 0; i < trace.length; i++) {
      const act = trace[i];
      const label = `scene-trace[${i}] ${JSON.stringify(act)}`;
      const sBefore = clone({
        selectedWall: h.getState().selectedWall,
        selectedScene: h.getState().selectedScene,
        pendingScene: h.getState().pendingScene ? { wall: h.getState().pendingScene.wall, expected: h.getState().pendingScene.expected } : null,
        wallPage: h.getState().wallPage,
        scenePage: h.getState().scenePage,
        activeBefore: activeSceneOf(h.getNhd().videowalls[h.getState().selectedWall]),
      });
      let out;
      let expectedNav = null;
      if (act.type === "panel") {
        const vBefore = expectedViewFor(h.getNhd(), h.getState(), h.cfg);
        if (act.suffix === "W1" || act.suffix === "W2") {
          const idx = act.suffix === "W1" ? 0 : 1;
          const w = vBefore.walls[h.getState().wallPage * h.cfg.WALL_SLOTS + idx];
          if (w !== undefined) expectedNav = { path: "NHD_VW_" + act.suffix, page: "P5" };
        }
        if (act.suffix === "SC1" || act.suffix === "SC2") {
          const idx = act.suffix === "SC1" ? 0 : 1;
          const sc = vBefore.scenes[h.getState().scenePage * h.cfg.SCENE_SLOTS + idx];
          if (sc !== undefined && vBefore.currentWall) expectedNav = { path: "NHD_VW_" + act.suffix, page: "P6" };
        }
        out = h.sendPanel(act.suffix, act.event);
        if ((act.suffix === "SC1" || act.suffix === "SC2") && expectedNav) {
          const idx = act.suffix === "SC1" ? 0 : 1;
          const sc = vBefore.scenes[h.getState().scenePage * h.cfg.SCENE_SLOTS + idx];
          const otherPending = sBefore.pendingScene && sBefore.pendingScene.wall === vBefore.currentWall && sBefore.pendingScene.expected !== sc;
          if (sBefore.activeBefore === sc && !otherPending) {
            assert.equal(out.scene.length, 0, `${label}: I6 violated — already-active scene resent scene active`);
          } else {
            assert.equal(out.scene.length, 1, `${label}: I6 violated — expected scene active command for ${sc}`);
            assert.equal(out.scene[0].wall, vBefore.currentWall, `${label}: wrong scene wall`);
            assert.equal(out.scene[0].scene, sc, `${label}: wrong scene name`);
            assert.equal(h.getState().pendingScene?.wall, vBefore.currentWall, `${label}: pendingScene wall mismatch`);
            assert.equal(h.getState().pendingScene?.expected, sc, `${label}: pendingScene expected mismatch`);
          }
          assert.equal(Object.keys(h.getState().holds).length, 0, `${label}: I2 violated — scene tap left hold active`);
        }
        if ((act.suffix === "W1" || act.suffix === "W2") && expectedNav) {
          assert.equal(Object.keys(h.getState().holds).length, 0, `${label}: I2 violated — wall tap left hold active`);
        }
        checkOutputs(out, h, expectedNav, label);
      } else if (act.type === "refresh") {
        h.setNhd(multiWallWorld(act.mainActive));
        out = h.sendRefresh("nhd.videowalls");
        if (sBefore.pendingScene) {
          const devActive = activeSceneOf(h.getNhd().videowalls[sBefore.pendingScene.wall]);
          if (devActive === sBefore.pendingScene.expected) {
            assert.equal(h.getState().pendingScene, null, `${label}: I1 violated — matching scene did not clear pendingScene`);
          } else {
            assert.ok(h.getState().pendingScene, `${label}: I1 violated — non-matching scene cleared pendingScene`);
          }
        }
        checkOutputs(out, h, null, label);
      } else if (act.type === "timer") {
        const desc = h.timerDescriptor({ id: act.id });
        out = h.fireTimer(act.id);
        if (desc.startsWith("pScene:")) {
          assert.equal(h.getState().pendingScene, null, `${label}: I1 violated — pendingScene timeout did not clear`);
          if (sBefore.pendingScene && h.getState().selectedWall === sBefore.pendingScene.wall && h.getState().selectedScene === sBefore.pendingScene.expected) {
            assert.fail(`${label}: I1 violated — pendingScene timeout did not clear matching selectedScene`);
          }
        }
        checkOutputs(out, h, null, label);
      }
      checkStateInvariants(h, label);
    }
    return h;
  }

  function dfs(trace, depth) {
    const h = replay(trace);
    const skey = `${depth}:${h.stateKey()}`;
    if (visited.has(skey)) return;
    visited.add(skey);
    statesVisited++;
    if (depth >= maxDepth) {
      checkIdleAfterFinalize(h, `scene-finalize`);
      return;
    }
    const acts = [
      { type: "panel", suffix: "W1", event: "Push" },
      { type: "panel", suffix: "W2", event: "Push" },
      { type: "panel", suffix: "SC_NEXT", event: "Push" },
      { type: "panel", suffix: "SC1", event: "Push" },
      { type: "panel", suffix: "SC2", event: "Push" },
      { type: "refresh", mainActive: { type: "scene", name: "Combined" } },
      { type: "refresh", mainActive: { type: "scene", name: "Split" } },
      { type: "refresh", mainActive: undefined },
    ];
    for (const t of h.activeTimers()) {
      acts.push({ type: "timer", id: t.id });
    }
    for (const act of acts) {
      transitions++;
      dfs([...trace, act], depth + 1);
    }
  }

  dfs([], 0);
  return { transitions, statesVisited };
}

// ---------- Suite 3: Logical screen + Hybrid mixed target + offline + input paging ----------
function hybridWorld(online = true, lsSrc = "in1", out3Src = "in2") {
  return {
    online,
    endpoints: {
      inputs: { "1": "IN1-Media", "2": "IN2-Laptop" },
      outputs: { "1": "OUT1-TL", "2": "OUT2-TR", "3": "OUT3-BL", "4": "OUT4-BR" },
    },
    routes: { video: { out3: out3Src, out4: "null" } },
    videowalls: {
      Main: {
        scenes: ["Hybrid"],
        active: { type: "scene", name: "Hybrid" },
        lscreens: { Hybrid_Top: lsSrc },
        outputs: { "1": true, "2": true, "3": true, "4": true },
        lscreenOutputs: { Hybrid_Top: { "1": true, "2": true } },
      },
    },
  };
}

function runSuiteHybridInterleavings(fnNode, maxDepth = 4) {
  let transitions = 0;
  let statesVisited = 0;
  const visited = new Set();

  function replay(trace) {
    const h = createHarness(fnNode, { IN_SLOTS: 1, TARGET_SLOTS: 2 }, hybridWorld(true, "in1", "in2"));
    h.sendRefresh();
    for (let i = 0; i < trace.length; i++) {
      const act = trace[i];
      const label = `hybrid-trace[${i}] ${JSON.stringify(act)}`;
      const pLsBefore = clone(h.getState().pendingLscreens);
      const pRtBefore = clone(h.getState().pendingRoutes);
      let out;
      if (act.type === "panel") {
        const vBefore = expectedViewFor(h.getNhd(), h.getState(), h.cfg);
        const slotIdx = act.suffix === "TG1" ? 0 : act.suffix === "TG2" ? 1 : -1;
        const tBefore = slotIdx >= 0 ? vBefore.targets[h.getState().targetPage * h.cfg.TARGET_SLOTS + slotIdx] : null;
        out = h.sendPanel(act.suffix, act.event);
        if (tBefore && tBefore.mode === "lscreen" && act.event === "Push") {
          assert.equal(out.lscreen.length, 1, `${label}: lscreen Push must emit Output 2`);
          assert.equal(out.clear.length, 0, `${label}: I2 violated — lscreen Push emitted clear`);
          assert.equal(out.route.length, 0, `${label}: I2 violated — lscreen Push emitted route`);
          assert.equal(h.getState().pendingLscreens["Main\0" + tBefore.key]?.expected, h.getState().selectedInput,
            `${label}: I1 violated — lscreen Push did not set pendingLscreen`);
        }
        if (tBefore && tBefore.mode === "lscreen" && act.event === "Release") {
          assert.equal(out.lscreen.length, 0, `${label}: lscreen Release must not emit`);
          assert.equal(out.route.length, 0, `${label}: lscreen Release must not emit route`);
        }
        checkOutputs(out, h, null, label);
      } else if (act.type === "refresh") {
        h.setNhd(hybridWorld(act.online, act.lsSrc, act.out3Src));
        out = h.sendRefresh("nhd.videowalls");
        for (const [pk, entry] of Object.entries(pLsBefore || {})) {
          if (parseRouteInput(act.lsSrc) === entry.expected) {
            assert.equal(h.getState().pendingLscreens[pk], undefined,
              `${label}: I1 violated — matching lscreen did not clear pendingLscreens[${pk}]`);
          } else {
            assert.ok(h.getState().pendingLscreens[pk],
              `${label}: I1 violated — differing lscreen cleared pendingLscreens[${pk}]`);
          }
        }
        for (const [k, entry] of Object.entries(pRtBefore || {})) {
          if (k === "3") {
            if (parseRouteInput(act.out3Src) === entry.expected) {
              assert.equal(h.getState().pendingRoutes[k], undefined, `${label}: I1 violated — matching route did not clear`);
            } else {
              assert.ok(h.getState().pendingRoutes[k], `${label}: I1 violated — differing route cleared`);
            }
          }
        }
        checkOutputs(out, h, null, label);
      } else if (act.type === "timer") {
        const desc = h.timerDescriptor({ id: act.id });
        out = h.fireTimer(act.id);
        if (desc.startsWith("pLs:")) {
          const pk = desc.slice(4).split("=")[0];
          assert.equal(h.getState().pendingLscreens[pk], undefined,
            `${label}: I1 violated — pendingLscreen timeout did not clear`);
        }
        if (desc.startsWith("pRt:")) {
          const k = desc.slice(4).split("=")[0];
          assert.equal(h.getState().pendingRoutes[k], undefined,
            `${label}: I1 violated — pendingRoute timeout did not clear`);
        }
        checkOutputs(out, h, null, label);
      }
      checkStateInvariants(h, label);
    }
    return h;
  }

  function dfs(trace, depth) {
    const h = replay(trace);
    const skey = `${depth}:${h.stateKey()}`;
    if (visited.has(skey)) return;
    visited.add(skey);
    statesVisited++;
    if (depth >= maxDepth) {
      checkIdleAfterFinalize(h, `hybrid-finalize`);
      return;
    }
    const acts = [
      { type: "panel", suffix: "IN_DN", event: "Push" },
      { type: "panel", suffix: "IN_UP", event: "Push" },
      { type: "panel", suffix: "TG1", event: "Push" },
      { type: "panel", suffix: "TG1", event: "Release" },
      { type: "panel", suffix: "TG2", event: "Push" },
      { type: "panel", suffix: "TG2", event: "Release" },
      { type: "refresh", online: false, lsSrc: "in1", out3Src: "in2" },
      { type: "refresh", online: true, lsSrc: "in2", out3Src: "in1" },
      { type: "refresh", online: true, lsSrc: "in1", out3Src: "null" },
    ];
    for (const t of h.activeTimers()) acts.push({ type: "timer", id: t.id });
    for (const act of acts) {
      transitions++;
      dfs([...trace, act], depth + 1);
    }
  }

  dfs([], 0);
  return { transitions, statesVisited };
}

// ---------- Suite 4: Exact timing boundaries, edge worlds & pending-timer hygiene ----------
function runSuiteBoundariesAndEdges(fnNode) {
  let checks = 0;

  // 1. CLEAR_HOLD_MS boundary: 799 ms -> tap route, no clear; 800 ms -> clear, no route
  {
    const h = createHarness(fnNode, { CLEAR_HOLD_MS: 800, EXPECT_TIMEOUT_MS: 8000 }, splitWorld({ out1: "null" }));
    checkOutputs(h.sendRefresh(), h, null, "b1-init");
    h.sendPanel("IN2", "Push");
    h.sendPanel("TG1", "Push");
    const t799 = h.tick(799);
    assert.equal(t799.clear.length, 0, "b1: hold fired at 799ms");
    const rel = h.sendPanel("TG1", "Release");
    assert.equal(rel.route.length, 1, "b1: release at 799ms must route");
    assert.equal(rel.clear.length, 0, "b1: release at 799ms must not clear");
    const tAfter = h.tick(100);
    assert.equal(tAfter.clear.length, 0, "b1: cancelled hold fired after release");
    // Advance to EXPECT_TIMEOUT_MS - 1 -> still pending
    h.tick(7899);
    assert.ok(h.getState().pendingRoutes["1"], "b1: pendingRoute expired early");
    const exp = h.tick(1);
    assert.equal(h.getState().pendingRoutes["1"], undefined, "b1: pendingRoute did not expire at 8000ms");
    assert.equal(h.activeTimers().length, 0, "b1: timer leaked after timeout");
    checkOutputs(exp, h, null, "b1-timeout");
    // Now exact 800ms hold
    h.sendPanel("TG1", "Push");
    const held = h.tick(800);
    assert.equal(held.clear.length, 1, "b1: hold did not fire at 800ms");
    assert.equal(held.route.length, 0, "b1: hold emitted route");
    const relAfter = h.sendPanel("TG1", "Release");
    assert.equal(relAfter.route.length, 0, "b1: release after hold fired route");
    checkStateInvariants(h, "b1-end");
    checkIdleAfterFinalize(h, "b1-finalize");
    checks += 6;
  }

  // 2. Superseded pendingScene, pendingLscreen, pendingRoute cancel previous timer
  {
    const h = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 3, TARGET_SLOTS: 4, EXPECT_TIMEOUT_MS: 8000 }, multiWallWorld());
    h.sendRefresh();
    h.sendPanel("W2", "Push"); // MainWall (Split active)
    h.sendPanel("SC1", "Push"); // Combined pending
    const oldSceneTimer = h.getState().pendingScene.timer;
    h.sendPanel("SC2", "Push"); // Split (otherPending=true -> recalls Split and replaces timer)
    assert.notEqual(h.getState().pendingScene.timer, oldSceneTimer, "b2: pendingScene timer not replaced");
    checkStateInvariants(h, "b2-scene-supersede");
    // Matching refresh clears pendingScene and cancels timer
    h.sendRefresh();
    assert.equal(h.getState().pendingScene, null, "b2: matching scene refresh did not clear pendingScene");
    assert.equal(h.activeTimers().length, 0, "b2: active timer remained after scene confirm");
    checkIdleAfterFinalize(h, "b2-finalize");
    checks += 3;
  }

  // 3. Superseded pendingLscreen & pendingRoute cancel old timer (no leak, no double fire)
  {
    const h = createHarness(fnNode, { IN_SLOTS: 2, TARGET_SLOTS: 4, EXPECT_TIMEOUT_MS: 8000 }, hybridWorld(true, "in1", "null"));
    h.sendRefresh();
    h.sendPanel("TG1", "Push"); // lscreen -> in1 (wait, sets pendingLscreen)
    const oldLsTimer = h.getState().pendingLscreens["Main\0Hybrid_Top"].timer;
    h.sendPanel("IN2", "Push");
    h.sendPanel("TG1", "Push"); // supersede with in2
    assert.notEqual(h.getState().pendingLscreens["Main\0Hybrid_Top"].timer, oldLsTimer);
    checkStateInvariants(h, "b3-ls-supersede");
    h.sendPanel("TG2", "Push");
    h.sendPanel("TG2", "Release"); // route out3 -> in2
    const oldRtTimer = h.getState().pendingRoutes["3"].timer;
    h.sendPanel("IN1", "Push");
    h.sendPanel("TG2", "Push");
    h.sendPanel("TG2", "Release"); // route out3 -> in1
    assert.notEqual(h.getState().pendingRoutes["3"].timer, oldRtTimer);
    checkStateInvariants(h, "b3-rt-supersede");
    // Fire timeout -> everything goes idle with 0 active timers
    h.tick(8000);
    assert.equal(h.activeTimers().length, 0, "b3: timers left after timeout");
    checkStateInvariants(h, "b3-idle");
    checks += 3;
  }

  // 4. Empty walls, no inputs, single wall falling back to nhd.videowallOutputs
  {
    const h = createHarness(fnNode, {}, { online: true, endpoints: { inputs: {}, outputs: {} }, videowalls: {} });
    const o = h.sendRefresh();
    checkOutputs(o, h, null, "b4-empty");
    checkStateInvariants(h, "b4-empty");
    assert.equal(h.sendPanel("W1", "Push").feedback.length, 0);
    assert.equal(h.sendPanel("SC1", "Push").feedback.length, 0);
    assert.equal(h.sendPanel("IN1", "Push").feedback.length, 0);
    assert.equal(h.sendPanel("TG1", "Push").feedback.length, 0);
    checks += 2;

    const h2 = createHarness(fnNode, { TARGET_SLOTS: 4 }, {
      online: true,
      endpoints: { inputs: {}, outputs: { "1": "OUT1-A", "2": "OUT2-B" } },
      routes: { video: {} },
      videowallOutputs: { "1": true, "2": true },
      videowalls: { Only: { scenes: ["S1"], active: { type: "scene", name: "S1" }, lscreens: {}, outputs: {} } },
    });
    const o2 = h2.sendRefresh();
    checkOutputs(o2, h2, null, "b4-fallback-outputs");
    // With no inputs, tap on decoder does not emit route, hold still clears
    h2.sendPanel("TG1", "Push");
    assert.equal(h2.sendPanel("TG1", "Release").route.length, 0, "b4: routed with no selected input");
    h2.sendPanel("TG1", "Push");
    const clr = h2.tick(800);
    assert.equal(clr.clear.length, 1, "b4: hold clear should work with no selected input");
    checkStateInvariants(h2, "b4-fallback-end");
    checkIdleAfterFinalize(h2, "b4-finalize");
    checks += 3;
  }

  // 5. Foreign path prefix, non-Push events, out-of-range slots, removed wall/scene while pending
  {
    const h = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 2 }, multiWallWorld());
    h.sendRefresh();
    assert.equal(h.sendPanel("W1", "Release").feedback.length, 0);
    assert.equal(h.sendPanel("SC1", "Release").feedback.length, 0);
    assert.equal(h.sendPanel("IN1", "Release").feedback.length, 0);
    assert.equal(h.sendPanel("TG_NEXT", "Release").feedback.length, 0);
    assert.equal(h.sendPanel("W9", "Push").feedback.length, 1, "out-of-range slot acts as refresh");
    assert.equal(h.sendPanel("W1", "Push", "OTHER").feedback.length, 1, "foreign path acts as refresh");
    // Switch to MainWall, trigger pendingScene=Combined, then remove Combined from scenes on refresh
    h.sendPanel("W2", "Push");
    h.sendPanel("SC1", "Push");
    const shrunk = multiWallWorld({ type: "scene", name: "Split" }, ["Split"]);
    h.setNhd(shrunk);
    checkOutputs(h.sendRefresh(), h, null, "b5-shrunk-scene");
    checkStateInvariants(h, "b5-shrunk-scene");
    // Expire pendingScene -> reverts cleanly, no phantom scene
    checkOutputs(h.tick(8000), h, null, "b5-shrunk-timeout");
    assert.equal(h.activeTimers().length, 0);
    // Remove MainWall entirely while pendingScene is set for it
    h.setNhd(multiWallWorld({ type: "scene", name: "Split" }));
    h.sendRefresh();
    h.sendPanel("W2", "Push");
    h.sendPanel("SC1", "Push");
    h.setNhd({ online: true, endpoints: { inputs: { "1": "IN1-A" }, outputs: {} }, videowalls: {} });
    checkOutputs(h.sendRefresh(), h, null, "b5-removed-wall");
    checkOutputs(h.tick(8000), h, null, "b5-removed-wall-timeout");
    assert.equal(h.activeTimers().length, 0);
    // Shrink while on page 2 (scenePage=1, targetPage=1) -> clampPage must pull back to 0
    h.setNhd(multiWallWorld({ type: "scene", name: "Split" }, ["Combined", "Split", "Hybrid"]));
    h.sendRefresh();
    h.sendPanel("W2", "Push");
    h.sendPanel("SC_NEXT", "Push");
    assert.equal(h.getState().scenePage, 1);
    h.sendPanel("TG_NEXT", "Push");
    assert.equal(h.getState().targetPage, 1);
    h.setNhd(multiWallWorld({ type: "scene", name: "Split" }, ["Split"]));
    checkOutputs(h.sendRefresh(), h, null, "b5-shrink-clamp-scene");
    assert.equal(h.getState().scenePage, 0, "b5: scenePage did not clamp on shrink");
    const oneOut = multiWallWorld({ type: "scene", name: "Split" }, ["Split"]);
    oneOut.videowalls.Main.outputs = { "1": true };
    h.setNhd(oneOut);
    checkOutputs(h.sendRefresh(), h, null, "b5-shrink-clamp-target");
    assert.equal(h.getState().targetPage, 0, "b5: targetPage did not clamp on shrink");
    checks += 5;
  }

  // 6. Wall switch clears holds, preserves pendingScene for original wall until timeout/confirm
  {
    const h = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4 }, multiWallWorld());
    h.sendRefresh();
    h.sendPanel("W2", "Push"); // MainWall
    h.sendPanel("SC1", "Push"); // Combined pending on MainWall
    h.sendPanel("W1", "Push"); // LobbyWall — should NOT clear MainWall's pendingScene yet
    assert.equal(h.getState().pendingScene?.wall, "Main");
    // Refresh confirming MainWall Combined clears pendingScene even while viewing LobbyWall
    h.setNhd(multiWallWorld({ type: "scene", name: "Combined" }));
    h.sendRefresh();
    assert.equal(h.getState().pendingScene, null);
    assert.equal(h.activeTimers().length, 0);
    checks += 2;
  }

  // 7. Wall or scene switch while hold active clears the hold
  {
    const h = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4 }, multiWallWorld());
    h.sendRefresh();
    h.sendPanel("W2", "Push");
    h.sendPanel("TG1", "Push");
    assert.equal(h.activeTimers().length, 1);
    h.sendPanel("SC1", "Push"); // clears holds, sets pendingScene
    const t = h.tick(800);
    assert.equal(t.clear.length, 0, "b7: hold fired after scene tap");
    assert.equal(h.activeTimers().length, 1, "b7: only pendingScene timer should be active");
    h.tick(7200);
    assert.equal(h.activeTimers().length, 0);

    h.setNhd(multiWallWorld({ type: "scene", name: "Split" }));
    h.sendRefresh();
    h.sendPanel("TG1", "Push");
    assert.equal(h.activeTimers().length, 1);
    h.sendPanel("W1", "Push"); // clears holds on wall switch
    const t2 = h.tick(800);
    assert.equal(t2.clear.length, 0, "b7: hold fired after wall tap");
    assert.equal(h.activeTimers().length, 0, "b7: wall switch left hold timer active");
    checks += 3;
  }

  // 8. Defensive stale-entry guards (simulating an already-queued callback firing after supersede)
  {
    const h = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, IN_SLOTS: 2, TARGET_SLOTS: 4 }, multiWallWorld());
    h.sendRefresh();
    h.sendPanel("W2", "Push");
    h.sendPanel("SC1", "Push"); // Combined pending
    const oldSceneId = h.getState().pendingScene.timer;
    h.sendPanel("SC2", "Push"); // Split supersedes
    assert.equal(h.fireTimerUnchecked(oldSceneId).feedback.length, 0, "b8: stale pendingScene callback fired");
    assert.ok(h.getState().pendingScene, "b8: stale pendingScene callback cleared live entry");

    const h2 = createHarness(fnNode, { IN_SLOTS: 2, TARGET_SLOTS: 4 }, hybridWorld(true, "in1", "null"));
    h2.sendRefresh();
    h2.sendPanel("TG1", "Push");
    const oldLsId = h2.getState().pendingLscreens["Main\0Hybrid_Top"].timer;
    h2.sendPanel("IN2", "Push");
    h2.sendPanel("TG1", "Push");
    assert.equal(h2.fireTimerUnchecked(oldLsId).feedback.length, 0, "b8: stale pendingLscreen callback fired");
    assert.equal(h2.getState().pendingLscreens["Main\0Hybrid_Top"]?.expected, 2, "b8: stale pendingLscreen cleared live entry");

    h2.sendPanel("TG2", "Push");
    h2.sendPanel("TG2", "Release");
    const oldRtId = h2.getState().pendingRoutes["3"].timer;
    h2.sendPanel("IN1", "Push");
    h2.sendPanel("TG2", "Push");
    h2.sendPanel("TG2", "Release");
    assert.equal(h2.fireTimerUnchecked(oldRtId).feedback.length, 0, "b8: stale pendingRoute callback fired");
    assert.equal(h2.getState().pendingRoutes["3"]?.expected, 1, "b8: stale pendingRoute cleared live entry");
    checks += 3;
  }

  // 9. Explicit idle convergence for every timer class (I5)
  {
    // Confirm paths
    const h = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, IN_SLOTS: 2, TARGET_SLOTS: 4 }, multiWallWorld());
    h.sendRefresh();
    h.sendPanel("W2", "Push");
    h.sendPanel("SC1", "Push");
    assert.equal(h.activeTimers().length, 1);
    h.setNhd(multiWallWorld({ type: "scene", name: "Combined" }));
    h.sendRefresh();
    assert.equal(h.activeTimers().length, 0, "b9: scene confirm left timer");

    // Hold -> clear -> confirm unrouted
    const h2 = createHarness(fnNode, { TARGET_SLOTS: 2 }, splitWorld({ out1: "in1" }));
    h2.sendRefresh();
    h2.sendPanel("TG1", "Push");
    h2.tick(800);
    h2.sendPanel("TG1", "Release");
    assert.equal(h2.activeTimers().length, 1);
    h2.setNhd(splitWorld({ out1: "null" }));
    h2.sendRefresh();
    assert.equal(h2.activeTimers().length, 0, "b9: hold-clear confirm left timer");

    // Hold -> clear -> timeout
    const h3 = createHarness(fnNode, { TARGET_SLOTS: 2 }, splitWorld({ out1: "in1" }));
    h3.sendRefresh();
    h3.sendPanel("TG1", "Push");
    h3.tick(800);
    h3.tick(8000);
    assert.equal(h3.activeTimers().length, 0, "b9: hold-clear timeout left timer");
    checks += 3;
  }

  // 10. Active decoder hold invalidated when scene, target, or view changes (I2)
  {
    // Push on lscreen TG1 after external scene change must not leave a stale hold timer
    const h = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4 }, multiWallWorld());
    h.sendRefresh();
    h.sendPanel("W2", "Push"); // Split active -> TG1 is decoder 1
    h.sendPanel("TG1", "Push"); // starts hold timer on slot 1 for outNum=1
    h.setNhd(multiWallWorld({ type: "scene", name: "Combined" }));
    h.sendRefresh();
    assert.equal(Object.keys(h.getState().holds).length, 0, "b10: external scene change left hold active");
    h.sendPanel("TG1", "Push"); // routes lscreen Full
    const t = h.tick(800);
    assert.equal(t.clear.length, 0, "b10: stale hold timer fired clear on out1 after scene change");

    // Release without a second Push after external scene change must not route or clear old decoder
    const h2 = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4 }, multiWallWorld());
    h2.sendRefresh();
    h2.sendPanel("W2", "Push");
    h2.sendPanel("TG1", "Push");
    h2.setNhd(multiWallWorld({ type: "scene", name: "Combined" }));
    h2.sendRefresh();
    const rel = h2.sendPanel("TG1", "Release");
    assert.equal(rel.route.length, 0, "b10: Release after external scene change routed old decoder");
    assert.equal(h2.tick(800).clear.length, 0, "b10: stale hold timer cleared old decoder after Release");

    // Silent scene change (no refresh) before Push on lscreen TG1 or before hold expiry
    const h3 = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4 }, multiWallWorld());
    h3.sendRefresh();
    h3.sendPanel("W2", "Push");
    h3.sendPanel("TG1", "Push");
    h3.setNhd(multiWallWorld({ type: "scene", name: "Combined" }));
    h3.sendPanel("TG1", "Push");
    assert.equal(h3.tick(800).clear.length, 0, "b10: Push after silent scene change left stale hold running");

    // Silent scene change (no refresh, no second Push) before hold timer expires
    const h3b = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4 }, multiWallWorld());
    h3b.sendRefresh();
    h3b.sendPanel("W2", "Push");
    h3b.sendPanel("TG1", "Push");
    h3b.setNhd(multiWallWorld({ type: "scene", name: "Combined" }));
    assert.equal(h3b.tick(800).clear.length, 0, "b10: hold timer cleared old decoder after silent scene change");

    // Already-queued stale hold callback must not fire clear
    const h4 = createHarness(fnNode, { TARGET_SLOTS: 2 }, splitWorld({ out1: "in1" }));
    h4.sendRefresh();
    h4.sendPanel("TG1", "Push");
    const oldHoldId = h4.getState().holds["1"].timer;
    h4.sendPanel("TG1", "Release");
    h4.sendPanel("TG1", "Push");
    const stale = h4.fireTimerUnchecked(oldHoldId);
    assert.equal(stale.clear.length, 0, "b10: stale hold timer callback emitted clear");
    assert.equal(stale.feedback.length, 0, "b10: stale hold timer callback emitted feedback");
    // Scene change where the same decoder remains at TG1 still cancels the hold
    const sameOutWorld = multiWallWorld();
    sameOutWorld.videowalls.Main.scenes.push("Split2");
    const h5 = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4 }, sameOutWorld);
    h5.sendRefresh();
    h5.sendPanel("W2", "Push");
    h5.sendPanel("TG1", "Push");
    const split2World = multiWallWorld({ type: "scene", name: "Split2" });
    split2World.videowalls.Main.scenes.push("Split2");
    h5.setNhd(split2World);
    h5.sendRefresh();
    assert.equal(Object.keys(h5.getState().holds).length, 0, "b10: scene change with same decoder at TG1 left hold active");
    assert.equal(h5.tick(800).clear.length, 0, "b10: hold timer cleared out1 after scene change to Split2");
    checks += 6;
  }

  return checks;
}

function verify(fnNode, quick = false) {
  const s1 = runSuiteHoldInterleavings(fnNode, quick ? 3 : 5);
  const s2 = runSuiteSceneInterleavings(fnNode, quick ? 3 : 4);
  const s3 = runSuiteHybridInterleavings(fnNode, quick ? 3 : 4);
  const s4 = runSuiteBoundariesAndEdges(fnNode);
  return {
    transitions: s1.transitions + s2.transitions + s3.transitions + s4,
    states: s1.statesVisited + s2.statesVisited + s3.statesVisited,
    suites: { hold: s1, scene: s2, hybrid: s3, boundaries: s4 },
  };
}

const t0 = Date.now();
const res = verify(source, false);
const elapsedMs = Date.now() - t0;
console.log(
  `PASS: Checked ${res.transitions} transitions across ${res.states} states ` +
  `(hold: ${res.suites.hold.transitions}/${res.suites.hold.statesVisited}, ` +
  `scene: ${res.suites.scene.transitions}/${res.suites.scene.statesVisited}, ` +
  `hybrid: ${res.suites.hybrid.transitions}/${res.suites.hybrid.statesVisited}, ` +
  `boundaries: ${res.suites.boundaries}) on ${path.relative(repoRoot, componentPath)} in ${elapsedMs} ms`,
);

if (selfTest) {
  const breaks = [
    // I1: pending lifecycle
    ["if (state.pendingScene) {\n        if (activeSceneOf(videowalls[state.pendingScene.wall]) === state.pendingScene.expected) {\n            if (state.pendingScene.timer) clearTimeout(state.pendingScene.timer);\n            state.pendingScene = null;\n        }\n    }",
     "if (false) {}"],
    ["if (parseRouteInput(rawSrc) === entry.expected) {\n            if (entry.timer) clearTimeout(entry.timer);\n            delete state.pendingLscreens[pKey];\n        }",
     "if (false) {}"],
    ["if (parseRouteInput(videoRoutes[\"out\" + key]) === entry.expected) {\n            if (entry.timer) clearTimeout(entry.timer);\n            delete state.pendingRoutes[key];\n        }",
     "if (false) {}"],
    ["if (state.pendingScene && state.pendingScene.timer) {\n        clearTimeout(state.pendingScene.timer);\n    }",
     ""],
    ["if (state.pendingLscreens[pKey] && state.pendingLscreens[pKey].timer) {\n        clearTimeout(state.pendingLscreens[pKey].timer);\n    }",
     ""],
    ["if (state.pendingRoutes[key] && state.pendingRoutes[key].timer) {\n        clearTimeout(state.pendingRoutes[key].timer);\n    }",
     ""],
    ["state.pendingScene = null;\n        if (state.selectedWall === wall && state.selectedScene === expected) state.selectedScene = null;",
     "if (state.selectedWall === wall && state.selectedScene === expected) state.selectedScene = null;"],
    ["if (state.selectedWall === wall && state.selectedScene === expected) state.selectedScene = null;",
     ""],
    ["delete state.pendingLscreens[pKey];\n        emitFeedback(null, null);",
     "emitFeedback(null, null);"],
    ["delete state.pendingRoutes[key];\n        emitFeedback(null, null);",
     "emitFeedback(null, null);"],
    ["if (state.pendingScene !== entry) return;", "if (false) return;"],
    ["if (state.pendingLscreens[pKey] !== entry) return;", "if (false) return;"],
    ["if (state.pendingRoutes[key] !== entry) return;", "if (false) return;"],

    // I2: hold-to-clear exclusivity
    ["if (!entry.fired && selectedInputValid(view))", "if (selectedInputValid(view))"],
    ["reconcileHolds(view);", ""],
    ["if (state.holds[targetSlot] !== entry) return;\n            entry.timer = null;\n            computeView();\n            if (state.holds[targetSlot] !== entry) return;",
     "entry.timer = null;"],
    ["if (entry.wall !== view.currentWall || entry.scene !== view.activeScene || entry.targetPage !== state.targetPage) {\n        return false;\n    }", ""],
    ["if (entry.timer) {\n            clearTimeout(entry.timer);\n            entry.timer = null;\n        }", ""],
    ["entry.fired = true;\n            setPendingRoute(outNum, null);", "setPendingRoute(outNum, null);"],
    ["if (previous && previous.timer) clearTimeout(previous.timer);", ""],
    // Note: TG_PREV/TG_NEXT/wall/scene clearAllHolds() calls are now backed by reconcileHolds(view) in computeView().

    // I3: feedback fields & valid statuses / page nav
    ["{ status: page > 0 ? 1 : 2, text1: \"\", text2, value: \"\" }",
     "{ status: page > 0 ? 1 : 2, text1: \"PREV\", text2, value: \"\" }"],
    ["const empty = () => ({ status: 3, text1: \"\", text2: \"\", value: \"\" });",
     "const empty = () => ({ status: 0, text1: \"\", text2: \"\", value: \"\" });"],
    ["status: page < pages - 1 ? 1 : 2", "status: page < pages - 1 ? 1 : 3"],
    ["if (nav && nav.path === path) payload.page = nav.page;", "if (nav) payload.page = nav.page;"],
    ["value: \"\"\n        });\n    }\n\n    arrows(\"SC_PREV\"", "});\n    }\n\n    arrows(\"SC_PREV\""],

    // I4 & I7: grounded paging, covered decoders, offline highlight
    ["return Math.max(0, Math.min(page, pages - 1));", "return Math.max(0, Math.min(page, pages));"],
    ["if (covered.has(num)) continue;", ""],
    ["status: online !== false && scene === activeScene ? 2 : 1", "status: scene === activeScene ? 2 : 1"],

    // I5: finalize timer hygiene
    ["if (entry && entry.timer) clearTimeout(entry.timer);\n        }\n        state.holds = {};",
     "}\n        state.holds = {};", "finalize"],
    ["if (state.pendingScene && state.pendingScene.timer) clearTimeout(state.pendingScene.timer);", "", "finalize"],
    ["if (entry && entry.timer) clearTimeout(entry.timer);\n        }\n        state[group] = {};",
     "}\n        state[group] = {};", "finalize"],

    // I6: already-active scene skip (v2.0.1)
    ["if (activeSceneOf(view.vw) === scene && !otherPending) {", "if (false) {"],
    ["if (activeSceneOf(view.vw) === scene && !otherPending) {", "if (activeSceneOf(view.vw) === scene) {"],
  ];

  const t1 = Date.now();
  for (const [from, to, part = "func"] of breaks) {
    assert.ok(source[part].includes(from), `stale break in ${part}: ${from.slice(0, 60)}`);
    const mutated = { ...source, [part]: source[part].replace(from, to) };
    let caught = false;
    try {
      verify(mutated, true);
    } catch (err) {
      if (err instanceof assert.AssertionError || /must never write/.test(err.message)) {
        caught = true;
      } else {
        throw err;
      }
    }
    assert.ok(caught, `missed deliberate break in ${part}: ${from.slice(0, 60)}`);
  }
  console.log(`PASS: ${breaks.length} deliberate breaks caught in ${Date.now() - t1} ms`);
}
