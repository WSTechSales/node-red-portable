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
const source = flow.find((n) => n.id === "avcomp_nvu_fn");
if (!source) {
  console.error(`FAIL: Node avcomp_nvu_fn not found in ${componentPath}`);
  process.exit(1);
}

const DEFAULT_CFG = {
  WALL_SLOTS: 2,
  SCENE_SLOTS: 2,
  TARGET_SLOTS: 2,
  SRC_SLOTS: 2,
  HOLD_MS: 800,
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

function isPlainObject(v) {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function asObject(v) {
  return isPlainObject(v) ? v : {};
}

function sortedNumericKeys(obj) {
  if (!obj || typeof obj !== "object") return [];
  const list = Array.isArray(obj) ? obj : Object.keys(obj);
  return list
    .map(Number)
    .filter((n) => Number.isSafeInteger(n) && n > 0)
    .sort((a, b) => a - b);
}

function parseRouteValue(raw) {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return { num: raw, alias: null };
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === "null") return { num: null, alias: null };
    const m = /^in([1-9]\d*)$/i.exec(trimmed);
    if (m) return { num: Number(m[1]), alias: null };
    return { num: null, alias: raw };
  }
  return { num: null, alias: null };
}

function activeSceneOf(vw) {
  return vw && vw.active && vw.active.type === "scene" && vw.active.name ? vw.active.name : null;
}

function createHarness(fnNode, cfgOverrides = {}, initialNhd = {}) {
  const cfg = { ...DEFAULT_CFG, ...cfgOverrides };
  const store = new Map();
  let nhd = clone(initialNhd);
  let now = 0;
  let nextTimerId = 1;
  const timers = new Map();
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
      for (const [k, v] of Object.entries(s.sceneHolds || {})) {
        if (v && v.timer === t.id) return `scHold:${k}:${v.wall}:${v.scene}`;
      }
      for (const [k, v] of Object.entries(s.srcHolds || {})) {
        if (v && v.timer === t.id) return `srcHold:${k}:in${v.inNum}:${v.targetKey}`;
      }
      return "orphan";
    },
    stateKey() {
      const s = store.get("state") || {};
      const scH = {};
      for (const [k, v] of Object.entries(s.sceneHolds || {}).sort()) {
        scH[k] = { w: v.wall, sc: v.scene, f: v.fired, t: Boolean(v.timer) };
      }
      const srH = {};
      for (const [k, v] of Object.entries(s.srcHolds || {}).sort()) {
        srH[k] = { inNum: v.inNum, sc: v.scene, tk: v.targetKey, lit: v.litAtPush, f: v.fired, t: Boolean(v.timer) };
      }
      const pLs = {};
      for (const [k, v] of Object.entries(s.pendingLscreens || {}).sort()) pLs[k] = v.expected;
      const pRt = {};
      for (const [k, v] of Object.entries(s.pendingRoutes || {}).sort()) pRt[k] = v.expected;
      const pSc = s.pendingScene ? `${s.pendingScene.wall}=${s.pendingScene.expected}` : null;
      return JSON.stringify({
        s: [s.selectedWall, s.viewedScene, s.selectedTarget, s.wallPage, s.scenePage, s.targetPage, s.srcPage, pSc, pLs, pRt, scH, srH],
        n: nhd,
      });
    },
  };
}

function wallActiveFor(wall, videowalls, state, online) {
  if (!wall) return null;
  if (online !== false && state.pendingScene && state.pendingScene.wall === wall) {
    return state.pendingScene.expected;
  }
  return activeSceneOf(videowalls[wall]);
}

function expectedViewFor(nhd, state) {
  const videowalls = asObject(nhd.videowalls);
  const inputs = asObject(nhd.endpoints && nhd.endpoints.inputs);
  const videoRoutes = asObject(nhd.routes && nhd.routes.video);
  const online = nhd.online;
  const walls = Object.keys(videowalls).sort();
  const inKeys = sortedNumericKeys(inputs);
  const currentWall = state.selectedWall;
  const vw = currentWall ? asObject(videowalls[currentWall]) : {};
  const scenes = Array.isArray(vw.scenes) ? vw.scenes : [];
  const activeScene = wallActiveFor(currentWall, videowalls, state, online);
  const p6Scene = state.viewedScene !== null ? state.viewedScene : activeScene;

  const targets = [];
  const covered = new Set();
  if (currentWall && p6Scene) {
    const lscreens = asObject(vw.lscreens);
    const lscreenOutputs = asObject(vw.lscreenOutputs);
    const lsKeys = Object.keys(lscreens).filter((k) => k.startsWith(p6Scene + "_")).sort();
    for (const key of lsKeys) {
      for (const n of sortedNumericKeys(lscreenOutputs[key])) covered.add(n);
      const pendingEntry = state.pendingLscreens[currentWall + "\0" + key];
      const info = online !== false && pendingEntry !== undefined
        ? { num: pendingEntry.expected, alias: null }
        : parseRouteValue(lscreens[key]);
      targets.push({ mode: "lscreen", selKey: "ls:" + key, key, lscreen: key.slice(p6Scene.length + 1), srcNum: info.num, srcAlias: info.alias });
    }
    let displayKeys = sortedNumericKeys(vw.outputs);
    if (displayKeys.length === 0 && walls.length === 1) displayKeys = sortedNumericKeys(nhd.videowallOutputs);
    for (const num of displayKeys) {
      if (covered.has(num)) continue;
      const pendingEntry = state.pendingRoutes[String(num)];
      const info = online !== false && pendingEntry !== undefined
        ? { num: pendingEntry.expected, alias: null }
        : parseRouteValue(videoRoutes["out" + num]);
      targets.push({ mode: "display", selKey: "out:" + num, outNum: num, srcNum: info.num, srcAlias: info.alias });
    }
  }
  const activeTarget = targets.find((t) => t.selKey === state.selectedTarget) || null;
  return { videowalls, walls, inputs, inKeys, online, currentWall, vw, scenes, activeScene, p6Scene, covered, targets, activeTarget };
}

function checkFeedback(fbArr, h, expectedNav, label) {
  const cfg = h.cfg;
  const s = h.getState();
  const nhd = h.getNhd();
  const v = expectedViewFor(nhd, s);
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
      assert.ok(
        expectedNav && expectedNav.path === item.path && expectedNav.page === p.page,
        `${label}: unexpected page nav on ${item.path}: ${JSON.stringify(p.page)} (expected ${JSON.stringify(expectedNav)})`,
      );
    }
    byPath.set(item.path, p);
  }
  if (expectedNav) {
    const target = byPath.get(expectedNav.path);
    assert.ok(target && target.page === expectedNav.page, `${label}: missing expected page nav ${JSON.stringify(expectedNav)}`);
  }

  const arrowChecks = [
    ["W_PREV", "W_NEXT", s.wallPage, Math.max(1, Math.ceil(v.walls.length / cfg.WALL_SLOTS))],
    ["SC_PREV", "SC_NEXT", s.scenePage, Math.max(1, Math.ceil(v.scenes.length / cfg.SCENE_SLOTS))],
    ["TG_PREV", "TG_NEXT", s.targetPage, Math.max(1, Math.ceil(v.targets.length / cfg.TARGET_SLOTS))],
    ["SRC_PREV", "SRC_NEXT", s.srcPage, Math.max(1, Math.ceil(v.inKeys.length / cfg.SRC_SLOTS))],
  ];
  for (const [prev, next, page, pages] of arrowChecks) {
    assert.ok(page >= 0 && page < pages, `${label}: page ${page} OOB for ${prev}`);
    const pp = byPath.get(pfx + prev);
    const np = byPath.get(pfx + next);
    assert.ok(pp && np, `${label}: missing arrow pair ${prev}/${next}`);
    assert.equal(pp.text1, "", `${label}: ${prev} text1 must be blank`);
    assert.equal(np.text1, "", `${label}: ${next} text1 must be blank`);
    assert.equal(pp.text2, `${page + 1}/${pages}`, `${label}: ${prev} text2 wrong`);
    assert.equal(np.text2, `${page + 1}/${pages}`, `${label}: ${next} text2 wrong`);
    assert.equal(pp.status, page > 0 ? 1 : 2, `${label}: ${prev} status wrong`);
    assert.equal(np.status, page < pages - 1 ? 1 : 2, `${label}: ${next} status wrong`);
  }

  // I3 + I4: P4 wall cards show active scene (never viewedScene)
  for (let slot = 1; slot <= cfg.WALL_SLOTS; slot++) {
    const p = byPath.get(pfx + "W" + slot);
    assert.ok(p && [1, 2, 3].includes(p.status), `${label}: W${slot} invalid`);
    const wall = v.walls[s.wallPage * cfg.WALL_SLOTS + (slot - 1)];
    if (wall === undefined) {
      assert.equal(p.status, 3, `${label}: empty W${slot} status`);
      assert.equal(p.text1, "", `${label}: empty W${slot} text1`);
      assert.equal(p.text2, "", `${label}: empty W${slot} text2`);
    } else {
      assert.equal(p.text1, wall, `${label}: W${slot} text1`);
      const wallAct = wallActiveFor(wall, v.videowalls, s, v.online);
      assert.equal(p.text2, v.online === false ? "Offline" : (wallAct || "No active scene"), `${label}: W${slot} active scene text2`);
      assert.equal(p.status, v.online !== false && wall === v.currentWall ? 2 : 1, `${label}: W${slot} selection status`);
    }
  }

  // I3 + I4: P5 scene cards show Active / hold to recall
  for (let slot = 1; slot <= cfg.SCENE_SLOTS; slot++) {
    const p = byPath.get(pfx + "SC" + slot);
    assert.ok(p && [1, 2, 3].includes(p.status), `${label}: SC${slot} invalid`);
    const scene = v.scenes[s.scenePage * cfg.SCENE_SLOTS + (slot - 1)];
    if (scene === undefined) {
      assert.equal(p.status, 3, `${label}: empty SC${slot} status`);
      assert.equal(p.text1, "", `${label}: empty SC${slot} text1`);
    } else {
      assert.equal(p.text1, scene, `${label}: SC${slot} text1`);
      const isAct = v.online !== false && scene === v.activeScene;
      assert.equal(p.status, isAct ? 2 : 1, `${label}: SC${slot} active status`);
      assert.equal(p.text2, v.online === false ? "Offline" : (isAct ? "Active" : "hold to recall"), `${label}: SC${slot} text2`);
    }
  }

  // I3 + I4 + I7: P6 target cards (left list)
  for (let slot = 1; slot <= cfg.TARGET_SLOTS; slot++) {
    const p = byPath.get(pfx + "TG" + slot);
    assert.ok(p && [1, 2, 3].includes(p.status), `${label}: TG${slot} invalid`);
    const t = v.targets[s.targetPage * cfg.TARGET_SLOTS + (slot - 1)];
    if (t === undefined) {
      assert.equal(p.status, 3, `${label}: empty TG${slot} status`);
      assert.equal(p.text1, "", `${label}: empty TG${slot} text1`);
    } else {
      assert.equal(p.status, v.online !== false && v.activeTarget && t.selKey === v.activeTarget.selKey ? 2 : 1, `${label}: TG${slot} status`);
      if (v.online === false) assert.equal(p.text2, "Offline", `${label}: offline TG${slot} text2`);
      if (t.mode === "display") assert.ok(!v.covered.has(t.outNum), `${label}: I7 covered decoder ${t.outNum} leaked`);
    }
  }

  // I3 + I4: P6 source cards (right grid) with hold: clear only on lit display target
  for (let slot = 1; slot <= cfg.SRC_SLOTS; slot++) {
    const p = byPath.get(pfx + "SRC" + slot);
    assert.ok(p && [1, 2, 3].includes(p.status), `${label}: SRC${slot} invalid`);
    const inNum = v.inKeys[s.srcPage * cfg.SRC_SLOTS + (slot - 1)];
    if (inNum === undefined) {
      assert.equal(p.status, 3, `${label}: empty SRC${slot} status`);
      assert.equal(p.text1, "", `${label}: empty SRC${slot} text1`);
    } else {
      const tgPage = v.targets.slice(s.targetPage * cfg.TARGET_SLOTS, (s.targetPage + 1) * cfg.TARGET_SLOTS);
      const targetVisible = !!v.activeTarget && tgPage.some(t => t.selKey === v.activeTarget.selKey);
      const isLit = v.online !== false && targetVisible && v.activeTarget.srcNum !== null && v.activeTarget.srcNum === inNum;
      assert.equal(p.status, isLit ? 2 : 1, `${label}: SRC${slot} lit status`);
      const expText2 = v.online === false ? "Offline" : (isLit && v.activeTarget.mode === "display" ? "hold: clear" : "IN" + inNum);
      assert.equal(p.text2, expText2, `${label}: SRC${slot} text2`);
    }
  }

  assert.equal(byPath.size, 8 + cfg.WALL_SLOTS + cfg.SCENE_SLOTS + cfg.TARGET_SLOTS + cfg.SRC_SLOTS, `${label}: fb count`);
}

function checkStateInvariants(h, label) {
  // I8: single context key, zero global writes
  assert.deepEqual(h.getStoreKeys(), ["state"], `${label}: I8 context keys must be ["state"]`);
  assert.equal(h.getGlobalWrites(), 0, `${label}: I8 wrote global context`);

  // I5: 1:1 timers <-> state entries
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
  for (const mapName of ["sceneHolds", "srcHolds"]) {
    for (const [slot, entry] of Object.entries(s[mapName] || {})) {
      if (!entry.fired) {
        assert.ok(entry.timer, `${label}: unfired ${mapName}[${slot}] missing timer`);
        expectedTimerIds.add(entry.timer);
      } else {
        assert.equal(entry.timer, null, `${label}: fired ${mapName}[${slot}] still has timer`);
      }
    }
  }
  const activeIds = new Set(active.map((t) => t.id));
  assert.equal(
    activeIds.size,
    expectedTimerIds.size,
    `${label}: active timers (${activeIds.size}) != expected (${expectedTimerIds.size}); active=${[...activeIds].map((id) => `${id}:${h.timerDescriptor({ id })}`)}`,
  );
  for (const id of expectedTimerIds) assert.ok(activeIds.has(id), `${label}: missing active timer ${id}`);
  for (const t of active) assert.notEqual(h.timerDescriptor(t), "orphan", `${label}: leaked orphan timer ${t.id}`);

  // I4: grounded viewedScene, activeTarget, pages
  const v = expectedViewFor(h.getNhd(), s);
  if (s.viewedScene !== null) assert.ok(v.scenes.includes(s.viewedScene), `${label}: I4 phantom viewedScene ${s.viewedScene}`);
  if (s.selectedTarget !== null) assert.ok(v.targets.some((t) => t.selKey === s.selectedTarget), `${label}: I4 phantom selectedTarget ${s.selectedTarget}`);
  assert.ok(s.wallPage >= 0 && s.wallPage < Math.max(1, Math.ceil(v.walls.length / h.cfg.WALL_SLOTS)), `${label}: wallPage OOB`);
  assert.ok(s.scenePage >= 0 && s.scenePage < Math.max(1, Math.ceil(v.scenes.length / h.cfg.SCENE_SLOTS)), `${label}: scenePage OOB`);
  assert.ok(s.targetPage >= 0 && s.targetPage < Math.max(1, Math.ceil(v.targets.length / h.cfg.TARGET_SLOTS)), `${label}: targetPage OOB`);
  assert.ok(s.srcPage >= 0 && s.srcPage < Math.max(1, Math.ceil(v.inKeys.length / h.cfg.SRC_SLOTS)), `${label}: srcPage OOB`);
}

function checkOutputs(out, h, expectedNav, label) {
  for (const fb of out.feedback) checkFeedback(fb, h, expectedNav, label);
  const v = expectedViewFor(h.getNhd(), h.getState());
  for (const msg of out.route) {
    assert.ok(Number.isSafeInteger(msg.input) && v.inKeys.includes(msg.input), `${label}: I7 invalid route input`);
    assert.equal(msg.stream, "all", `${label}: route stream must be all`);
  }
  for (const msg of out.lscreen) {
    assert.ok(Number.isSafeInteger(msg.input) && v.inKeys.includes(msg.input), `${label}: I7 invalid lscreen input`);
  }
  for (const msg of out.clear) {
    assert.equal(msg.stream, "all", `${label}: clear stream must be all`);
  }
}

function checkIdleAfterFinalize(h, label) {
  h.finalize();
  assert.equal(h.activeTimers().length, 0, `${label}: I5 finalize left active timers`);
  const s = h.getState();
  assert.equal(s.pendingScene, null, `${label}: finalize left pendingScene`);
  assert.equal(Object.keys(s.pendingLscreens || {}).length, 0, `${label}: finalize left pendingLscreens`);
  assert.equal(Object.keys(s.pendingRoutes || {}).length, 0, `${label}: finalize left pendingRoutes`);
  assert.equal(Object.keys(s.sceneHolds || {}).length, 0, `${label}: finalize left sceneHolds`);
  assert.equal(Object.keys(s.srcHolds || {}).length, 0, `${label}: finalize left srcHolds`);
}

// ---------- Worlds ----------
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
        active: mainActive === null ? undefined : mainActive,
        lscreens: { Combined_Full: "in1", Hybrid_Top: "in2" },
        outputs: { "1": true, "2": true, "3": true, "4": true },
        lscreenOutputs: { Combined_Full: { "1": true, "2": true, "3": true, "4": true }, Hybrid_Top: { "1": true, "2": true } },
      },
    },
  };
}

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

// ---------- Suite 1: P6 source hold / tap / clear / timeout / target & source paging ----------
function runSuiteSourceInterleavings(fnNode, maxDepth = 4) {
  let transitions = 0;
  let statesVisited = 0;
  const visited = new Set();

  function replay(trace) {
    const h = createHarness(fnNode, { TARGET_SLOTS: 2, SRC_SLOTS: 2 }, splitWorld({ out1: "in1", out2: "null" }));
    h.sendRefresh();
    const tracker = { srcHold: {}, lastTarget: h.getState().selectedTarget, seq: 0, pushAt: {}, routeAt: {} };
    for (let i = 0; i < trace.length; i++) {
      const act = trace[i];
      const label = `src-trace[${i}] ${JSON.stringify(act)}`;
      const pRtBefore = clone(h.getState().pendingRoutes);
      const prevTimers = new Map(h.activeTimers().map((t) => [t.id, h.timerDescriptor(t)]));
      let out;

      if (act.type === "panel") {
        const vBefore = expectedViewFor(h.getNhd(), h.getState());
        const prevTargetPage = h.getState().targetPage;
        const holdBefore = act.suffix === "SRC1" ? clone(h.getState().srcHolds["1"]) : null;
        const shownBefore = clone(h.getState().shown || {});
        out = h.sendPanel(act.suffix, act.event);
        // I9: a press acts only on what the panel showed: the shown target, and the input the pressed slot showed
        const srcM = /^SRC(\d+)$/.exec(act.suffix);
        const tgVisible = Object.entries(shownBefore.ids || {}).filter(([k]) => /^TG\d+$/.test(k)).map(([, v]) => v);
        if (out.route.length || out.lscreen.length) {
          assert.ok(tgVisible.includes(shownBefore.target), `${label}: I9 acted on a target not visible on the panel`);
        }
        for (const r of out.route) {
          assert.ok(String(shownBefore.target).endsWith("\u0000out:" + r.output), `${label}: I9 routed a display the panel did not show selected`);
          if (srcM) assert.equal((shownBefore.ids || {})[act.suffix], r.input, `${label}: I9 routed an input the slot did not show`);
        }
        for (const r of out.lscreen) {
          assert.equal(shownBefore.target, `${r.wall}\u0000ls:${r.scene}_${r.lscreen}`, `${label}: I9 sent a Logical Screen the panel did not show selected`);
        }
        const srcPushed = /^SRC(\d+)$/.exec(act.suffix);
        if (srcPushed && act.event === "Push") tracker.pushAt[srcPushed[1]] = ++tracker.seq;
        if (act.suffix === "SRC1" && act.event === "Push") {
          const e = h.getState().srcHolds["1"];
          if (e) tracker.srcHold[1] = { litAtPush: e.litAtPush, inNum: e.inNum, cleared: false };
        }
        if (act.suffix === "SRC1" && act.event === "Release") {
          const rec = tracker.srcHold[1];
          delete tracker.srcHold[1];
          if (holdBefore && holdBefore.fired) {
            assert.equal(out.route.length, 0, `${label}: I2 Release after hold fired route`);
            assert.equal(out.lscreen.length, 0, `${label}: I2 Release after hold fired lscreen`);
          }
          if (out.route.length > 0) {
            assert.equal(out.clear.length, 0, `${label}: I2 single Release emitted both route and clear`);
            assert.equal(h.getState().pendingRoutes[String(out.route[0].output)]?.expected, out.route[0].input, `${label}: I1 route missing pending`);
          }
          if (rec && !rec.litAtPush && holdBefore?.fired) {
            assert.equal(out.clear.length, 0, `${label}: I2 unlit hold cleared`);
          }
        }
        if (act.suffix === "SCENES") {
          assert.equal(Object.keys(h.getState().srcHolds).length, 0, `${label}: I2 ${act.suffix} left srcHolds`);
        }
        if (act.suffix === "TG2" && vBefore.targets[h.getState().targetPage * h.cfg.TARGET_SLOTS + 1]) {
          assert.equal(Object.keys(h.getState().srcHolds).length, 0, `${label}: I2 ${act.suffix} left srcHolds`);
        }
        if (act.suffix === "TG_NEXT" && h.getState().targetPage !== prevTargetPage) {
          assert.equal(Object.keys(h.getState().srcHolds).length, 0, `${label}: I2 TG_NEXT left srcHolds`);
        }
        checkOutputs(out, h, null, label);
        for (const r of out.route) tracker.routeAt[r.output] = ++tracker.seq;
      } else if (act.type === "silent") {
        h.setNhd(splitWorld(act.routes)); // device state changes with no refresh message yet
        out = { route: [], clear: [], lscreen: [], scene: [], feedback: [] };
      } else if (act.type === "refresh") {
        h.setNhd(splitWorld(act.routes));
        out = h.sendRefresh("nhd.routes");
        for (const [k, entry] of Object.entries(pRtBefore || {})) {
          const actual = parseRouteValue(act.routes["out" + k]);
          const match = entry.expected === null ? (actual.num === null && actual.alias === null) : actual.num === entry.expected;
          if (match) assert.equal(h.getState().pendingRoutes[k], undefined, `${label}: I1 matching route left pending`);
          else assert.ok(h.getState().pendingRoutes[k], `${label}: I1 differing route cleared pending`);
        }
        checkOutputs(out, h, null, label);
      } else if (act.type === "timer") {
        const desc = prevTimers.get(act.id);
        const slot = desc?.startsWith("srcHold:") ? Number(desc.split(":")[1]) : 0;
        const holdAtStart = slot ? clone(h.getState().srcHolds[String(slot)]) : null;
        out = h.fireTimer(act.id);
        if (slot) {
          if (!holdAtStart.litAtPush) {
            assert.equal(out.clear.length, 0, `${label}: I2 unlit source hold emitted clear`);
            assert.equal(out.route.length, 0, `${label}: I2 unlit source hold emitted route`);
          } else if (out.clear.length > 0) {
            // I9: a hold clears only a source the panel showed lit
            assert.equal(holdAtStart.litAtPush, true, `${label}: I9 hold cleared a source not shown lit`);
            // I2: a hold never clears a route sent after that hold's own press (another finger's tap wins)
            assert.ok((tracker.pushAt[slot] || 0) > (tracker.routeAt[out.clear[0].output] || 0),
              `${label}: I2 hold cleared a route sent after its press`);
            assert.equal(out.clear.length, 1, `${label}: I2 hold emitted >1 clear`);
            assert.equal(out.route.length, 0, `${label}: I2 hold emitted route`);
            assert.equal(h.getState().pendingRoutes[String(out.clear[0].output)]?.expected, null, `${label}: I1 clear missing pending=null`);
          }
        } else if (desc?.startsWith("pRt:")) {
          const k = desc.slice(4).split("=")[0];
          assert.equal(h.getState().pendingRoutes[k], undefined, `${label}: I1 pendingRoute timeout left entry`);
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
    if (depth === 0 || depth >= maxDepth) {
      checkIdleAfterFinalize(h, `src-finalize`);
      if (depth >= maxDepth) return;
    }
    const acts = [
      { type: "panel", suffix: "SRC1", event: "Push" },
      { type: "panel", suffix: "SRC1", event: "Release" },
      { type: "panel", suffix: "SRC2", event: "Push" },
      { type: "panel", suffix: "SRC2", event: "Release" },
      { type: "panel", suffix: "TG2", event: "Push" },
      { type: "panel", suffix: "TG_NEXT", event: "Push" },
      { type: "panel", suffix: "SCENES", event: "Push" },
      { type: "refresh", routes: { out1: "in1", out2: "null" } },
      { type: "refresh", routes: { out1: "in2", out2: "null" } },
      { type: "refresh", routes: { out1: "null", out2: "null" } },
      { type: "silent", routes: { out1: "in2", out2: "null" } },
    ];
    for (const t of h.activeTimers()) acts.push({ type: "timer", id: t.id });
    for (const act of acts) {
      transitions++;
      if (transitions % 250 === 0) checkIdleAfterFinalize(replay([...trace, act]), `src-finalize-mid`);
      dfs([...trace, act], depth + 1);
    }
  }

  dfs([], 0);
  return { transitions, statesVisited };
}

// ---------- Suite 2: P4 wall tap -> P6, P5 scene tap -> P6 (no recall), P5 hold -> recall in place ----------
function runSuiteSceneInterleavings(fnNode, maxDepth = 4) {
  let transitions = 0;
  let statesVisited = 0;
  const visited = new Set();

  function replay(trace) {
    const h = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 2, SRC_SLOTS: 2 }, multiWallWorld());
    h.sendRefresh();
    h.sendPanel("W2", "Push"); // start on Main (3 scenes, active Split)
    for (let i = 0; i < trace.length; i++) {
      const act = trace[i];
      const label = `scene-trace[${i}] ${JSON.stringify(act)}`;
      const pScBefore = h.getState().pendingScene ? { wall: h.getState().pendingScene.wall, expected: h.getState().pendingScene.expected } : null;
      const prevTimers = new Map(h.activeTimers().map((t) => [t.id, h.timerDescriptor(t)]));
      let out;
      let expectedNav = null;

      if (act.type === "panel") {
        const vBefore = expectedViewFor(h.getNhd(), h.getState());
        const scHoldBefore = act.suffix === "SC1" || act.suffix === "SC2" ? clone(h.getState().sceneHolds[act.suffix.slice(2)]) : null;
        if ((act.suffix === "W1" || act.suffix === "W2") && act.event === "Push") {
          const w = vBefore.walls[h.getState().wallPage * h.cfg.WALL_SLOTS + (Number(act.suffix.slice(1)) - 1)];
          if (w !== undefined) expectedNav = { path: "NHD_VW_" + act.suffix, page: "P6" };
        }
        if ((act.suffix === "SC1" || act.suffix === "SC2") && act.event === "Release" && scHoldBefore && !scHoldBefore.fired) {
          if (vBefore.currentWall === scHoldBefore.wall && vBefore.scenes.includes(scHoldBefore.scene)) {
            expectedNav = { path: "NHD_VW_" + act.suffix, page: "P6" };
          }
        }
        out = h.sendPanel(act.suffix, act.event);
        if ((act.suffix === "W1" || act.suffix === "W2") && expectedNav) {
          assert.equal(out.scene.length, 0, `${label}: I6 wall tap sent scene active`);
          assert.equal(h.getState().viewedScene, null, `${label}: I6 wall tap kept viewedScene`);
          assert.equal(Object.keys(h.getState().sceneHolds).length, 0, `${label}: I6 wall tap left sceneHolds`);
        }
        if ((act.suffix === "SC1" || act.suffix === "SC2") && act.event === "Release") {
          assert.equal(out.scene.length, 0, `${label}: I6 scene tap sent scene active`);
          if (expectedNav) {
            assert.equal(Object.keys(h.getState().sceneHolds).length, 0, `${label}: I6 scene tap left another sceneHold active`);
            assert.equal(Object.keys(h.getState().srcHolds).length, 0, `${label}: I6 scene tap left srcHolds active`);
          }
        }
        checkOutputs(out, h, expectedNav, label);
      } else if (act.type === "refresh") {
        h.setNhd(multiWallWorld(act.mainActive));
        out = h.sendRefresh("nhd.videowalls");
        if (pScBefore) {
          const devAct = activeSceneOf(h.getNhd().videowalls[pScBefore.wall]);
          if (devAct === pScBefore.expected) assert.equal(h.getState().pendingScene, null, `${label}: I1 matching scene left pendingScene`);
          else assert.ok(h.getState().pendingScene, `${label}: I1 differing scene cleared pendingScene`);
        }
        checkOutputs(out, h, null, label);
      } else if (act.type === "timer") {
        const desc = prevTimers.get(act.id);
        out = h.fireTimer(act.id);
        if (desc?.startsWith("scHold:")) {
          assert.equal(out.scene.length, 1, `${label}: I6 scene hold did not emit 1 scene active`);
          assert.equal(h.getState().viewedScene, null, `${label}: I6 scene hold kept viewedScene`);
          assert.equal(h.getState().pendingScene?.expected, out.scene[0].scene, `${label}: I1 scene hold missing pendingScene`);
          // Scene hold must NEVER emit page
          checkOutputs(out, h, null, label);
        } else if (desc?.startsWith("pScene:")) {
          assert.equal(h.getState().pendingScene, null, `${label}: I1 pendingScene timeout left entry`);
          checkOutputs(out, h, null, label);
        } else {
          checkOutputs(out, h, null, label);
        }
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
      { type: "panel", suffix: "SC1", event: "Push" },
      { type: "panel", suffix: "SC1", event: "Release" },
      { type: "panel", suffix: "SC2", event: "Push" },
      { type: "panel", suffix: "SC2", event: "Release" },
      { type: "panel", suffix: "SC_NEXT", event: "Push" },
      { type: "refresh", mainActive: { type: "scene", name: "Combined" } },
      { type: "refresh", mainActive: { type: "scene", name: "Split" } },
      { type: "refresh", mainActive: null },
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

// ---------- Suite 3: Hybrid mixed Logical Screen + display + offline ----------
function runSuiteHybridInterleavings(fnNode, maxDepth = 4) {
  let transitions = 0;
  let statesVisited = 0;
  const visited = new Set();

  function replay(trace) {
    const h = createHarness(fnNode, { TARGET_SLOTS: 2, SRC_SLOTS: 1 }, hybridWorld(true, "in1", "in2"));
    h.sendRefresh();
    for (let i = 0; i < trace.length; i++) {
      const act = trace[i];
      const label = `hybrid-trace[${i}] ${JSON.stringify(act)}`;
      const pLsBefore = clone(h.getState().pendingLscreens);
      const prevTimers = new Map(h.activeTimers().map((t) => [t.id, h.timerDescriptor(t)]));
      let out;

      if (act.type === "panel") {
        const vBefore = expectedViewFor(h.getNhd(), h.getState());
        const prevTargetPage = h.getState().targetPage;
        const holdBefore = act.suffix === "SRC1" ? clone(h.getState().srcHolds["1"]) : null;
        out = h.sendPanel(act.suffix, act.event);
        if (act.suffix === "SRC1" && act.event === "Release" && holdBefore && !holdBefore.fired) {
          if (vBefore.activeTarget?.mode === "lscreen") {
            assert.equal(out.lscreen.length, 1, `${label}: I2 lscreen source tap did not emit Output 2`);
            assert.equal(out.route.length, 0, `${label}: I2 lscreen tap emitted route`);
            assert.equal(out.clear.length, 0, `${label}: I2 lscreen tap emitted clear`);
            assert.equal(h.getState().pendingLscreens["Main\0" + vBefore.activeTarget.key]?.expected, holdBefore.inNum, `${label}: I1 lscreen pending missing`);
          }
        }
        checkOutputs(out, h, null, label);
      } else if (act.type === "refresh") {
        h.setNhd(hybridWorld(act.online, act.lsSrc, act.out3Src));
        out = h.sendRefresh("nhd.videowalls");
        for (const [pk, entry] of Object.entries(pLsBefore || {})) {
          if (parseRouteValue(act.lsSrc).num === entry.expected) assert.equal(h.getState().pendingLscreens[pk], undefined, `${label}: I1 matching lscreen left pending`);
          else assert.ok(h.getState().pendingLscreens[pk], `${label}: I1 differing lscreen cleared pending`);
        }
        checkOutputs(out, h, null, label);
      } else if (act.type === "timer") {
        const desc = prevTimers.get(act.id);
        out = h.fireTimer(act.id);
        if (desc?.startsWith("srcHold:") && desc.includes(":ls:")) {
          assert.equal(out.clear.length, 0, `${label}: I2 Logical Screen hold emitted clear`);
          assert.equal(out.lscreen.length, 0, `${label}: I2 Logical Screen hold emitted lscreen`);
          assert.equal(out.route.length, 0, `${label}: I2 Logical Screen hold emitted route`);
        }
        if (desc?.startsWith("pLs:")) {
          const pk = desc.slice(4).split("=")[0];
          assert.equal(h.getState().pendingLscreens[pk], undefined, `${label}: I1 pendingLscreen timeout left entry`);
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
      { type: "panel", suffix: "TG1", event: "Push" },
      { type: "panel", suffix: "TG2", event: "Push" },
      { type: "panel", suffix: "SRC_NEXT", event: "Push" },
      { type: "panel", suffix: "SRC1", event: "Push" },
      { type: "panel", suffix: "SRC1", event: "Release" },
      { type: "refresh", online: false, lsSrc: "in1", out3Src: "in2" },
      { type: "refresh", online: true, lsSrc: "in2", out3Src: "in1" },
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

// ---------- Suite 4: Exact timing boundaries & edge worlds ----------
function runSuiteBoundariesAndEdges(fnNode) {
  let checks = 0;

  // 1. HOLD_MS boundary on P6 lit source (799ms -> tap route, 800ms -> clear, no route on Release)
  {
    const h = createHarness(fnNode, { HOLD_MS: 800, EXPECT_TIMEOUT_MS: 8000 }, splitWorld({ out1: "in1" }));
    checkOutputs(h.sendRefresh(), h, null, "b1-init");
    h.sendPanel("SRC1", "Push");
    assert.equal(h.tick(799).clear.length, 0, "b1: clear fired at 799ms");
    const rel = h.sendPanel("SRC1", "Release");
    assert.equal(rel.route.length, 1, "b1: release at 799ms must route");
    assert.equal(rel.clear.length, 0, "b1: release at 799ms must not clear");
    assert.equal(h.tick(100).clear.length, 0, "b1: cancelled hold fired");
    h.tick(7899);
    assert.ok(h.getState().pendingRoutes["1"], "b1: pendingRoute expired early");
    checkOutputs(h.tick(1), h, null, "b1-timeout");
    assert.equal(h.getState().pendingRoutes["1"], undefined, "b1: pendingRoute did not expire at 8000ms");
    assert.equal(h.activeTimers().length, 0, "b1: timer leaked");

    h.sendPanel("SRC1", "Push");
    const held = h.tick(800);
    assert.equal(held.clear.length, 1, "b1: clear did not fire at 800ms");
    assert.equal(h.sendPanel("SRC1", "Release").route.length, 0, "b1: release after hold routed");
    checkIdleAfterFinalize(h, "b1-fin");
    checks += 6;
  }

  // 1b. Two fingers: hold lit SRC1, tap SRC2 at 600 ms, reach 800 ms before the device confirms -> route IN2, no clear
  {
    const h = createHarness(fnNode, { HOLD_MS: 800, EXPECT_TIMEOUT_MS: 8000 }, splitWorld({ out1: "in1" }));
    checkOutputs(h.sendRefresh(), h, null, "b1b-init");
    h.sendPanel("SRC1", "Push");
    h.tick(600);
    h.sendPanel("SRC2", "Push");
    const tap = h.sendPanel("SRC2", "Release");
    assert.equal(tap.route.length, 1, "b1b: tap on SRC2 did not route");
    assert.equal(h.tick(300).clear.length, 0, "b1b: held SRC1 cleared the route SRC2 just sent");
    assert.equal(h.sendPanel("SRC1", "Release").route.length, 0, "b1b: release of the cancelled hold routed");
    checkIdleAfterFinalize(h, "b1b-fin");
    checks += 3;
  }

  // 2. HOLD_MS boundary on P5 scene (799ms -> open P6 without recall, 800ms -> recall in place without page)
  {
    const h = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4, HOLD_MS: 800 }, multiWallWorld());
    h.sendRefresh();
    h.sendPanel("W2", "Push"); // Main (Split active)
    h.sendPanel("SC1", "Push"); // Combined (inactive)
    assert.equal(h.tick(799).scene.length, 0, "b2: scene recalled at 799ms");
    const tapOut = h.sendPanel("SC1", "Release");
    assert.equal(tapOut.scene.length, 0, "b2: scene tap emitted Output 1");
    checkOutputs(tapOut, h, { path: "NHD_VW_SC1", page: "P6" }, "b2-tap");
    assert.equal(h.getState().viewedScene, "Combined", "b2: tap inactive scene did not set viewedScene");

    // Re-tapping W2 clears viewedScene back to active scene
    const w2Out = h.sendPanel("W2", "Push");
    assert.equal(h.getState().viewedScene, null, "b2: wall tap did not clear viewedScene");
    checkOutputs(w2Out, h, { path: "NHD_VW_W2", page: "P6" }, "b2-w2-reset");

    // Tap SC1 again so viewedScene is non-null, then hold SC1 for 800ms -> recalls in place, clears viewedScene, no page
    h.sendPanel("SC1", "Push");
    h.sendPanel("SC1", "Release");
    assert.equal(h.getState().viewedScene, "Combined");
    h.sendPanel("SC1", "Push");
    const rec = h.tick(800);
    assert.equal(rec.scene.length, 1, "b2: scene hold did not recall at 800ms");
    assert.equal(h.getState().viewedScene, null, "b2: scene hold did not clear viewedScene");
    checkOutputs(rec, h, null, "b2-hold");
    const relAfter = h.sendPanel("SC1", "Release");
    assert.equal(relAfter.feedback.length, 0, "b2: release after scene hold emitted feedback/page");
    checkIdleAfterFinalize(h, "b2-fin");
    // Overlapping SC1 hold + SC2 tap cancels SC1 hold so it cannot recall Combined behind P6
    {
      const ho = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4, HOLD_MS: 800 }, multiWallWorld());
      ho.sendRefresh();
      ho.sendPanel("W2", "Push"); // Main (Split active)
      ho.sendPanel("SC1", "Push"); // hold Combined
      ho.sendPanel("SC2", "Push"); // start tap on Split
      const tapSc2 = ho.sendPanel("SC2", "Release");
      checkOutputs(tapSc2, ho, { path: "NHD_VW_SC2", page: "P6" }, "b2-overlap-tap");
      assert.equal(Object.keys(ho.getState().sceneHolds).length, 0, "b2: overlapping SC2 tap left SC1 hold active");
      assert.equal(ho.tick(800).scene.length, 0, "b2: stale SC1 hold recalled Combined after SC2 tap");
      ho.sendPanel("SC1", "Release");
      checkIdleAfterFinalize(ho, "b2-overlap-fin");
    }

    checks += 6;
  }

  // 3. Unlit source hold and Logical Screen source hold do nothing (no clear, no route)
  {
    const h = createHarness(fnNode, { TARGET_SLOTS: 2, SRC_SLOTS: 2 }, splitWorld({ out1: "in1" }));
    h.sendRefresh();
    h.sendPanel("SRC2", "Push"); // unlit
    assert.equal(h.tick(800).clear.length, 0, "b3: unlit hold cleared");
    const rel = h.sendPanel("SRC2", "Release");
    assert.equal(rel.route.length, 0, "b3: unlit hold routed on release");

    const h2 = createHarness(fnNode, { TARGET_SLOTS: 2, SRC_SLOTS: 2 }, hybridWorld(true, "in1", "in2"));
    h2.sendRefresh();
    h2.sendPanel("SRC1", "Push"); // lit on Logical Screen
    const t = h2.tick(800);
    assert.equal(t.clear.length, 0, "b3: lscreen hold cleared");
    assert.equal(t.lscreen.length, 0, "b3: lscreen hold emitted lscreen");
    assert.equal(h2.sendPanel("SRC1", "Release").lscreen.length, 0, "b3: lscreen release after hold emitted");
    checks += 4;
  }

  // 4. Raw unknown source alias keeps pending clear alive until alias is gone
  {
    const h = createHarness(fnNode, { TARGET_SLOTS: 2, SRC_SLOTS: 2 }, splitWorld({ out1: "in1" }));
    h.sendRefresh();
    h.sendPanel("SRC1", "Push");
    h.tick(800);
    h.sendPanel("SRC1", "Release");
    h.setNhd(splitWorld({ out1: "RawUnknown" }));
    h.sendRefresh();
    assert.ok(h.getState().pendingRoutes["1"], "b4: pending clear prematurely confirmed by unknown alias");
    h.setNhd(splitWorld({ out1: "null" }));
    h.sendRefresh();
    assert.equal(h.getState().pendingRoutes["1"], undefined, "b4: pending clear did not confirm on null");
    checks += 2;
  }

  // 5. Silent scene reorder, removal, and view changes cancel sceneHolds & srcHolds; defensive stale guards
  {
    const h = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4, SRC_SLOTS: 2 }, multiWallWorld());
    h.sendRefresh();
    h.sendPanel("W2", "Push");
    h.sendPanel("SC1", "Push"); // Combined
    const oldScId = h.getState().sceneHolds["1"].timer;
    // Reorder Alpha before Combined silently
    h.setNhd(multiWallWorld({ type: "scene", name: "Split" }, ["Alpha", "Combined", "Split"]));
    assert.equal(h.tick(800).scene.length, 0, "b5: reordered scene hold fired");
    assert.equal(h.fireTimerUnchecked(oldScId).scene.length, 0, "b5: stale sceneHold callback fired");

    // Silent scene change with same decoder at TG1 cancels srcHold
    const sameOut = multiWallWorld();
    sameOut.videowalls.Main.scenes.push("Split2");
    const h2 = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4, SRC_SLOTS: 2 }, sameOut);
    h2.sendRefresh();
    h2.sendPanel("W2", "Push");
    h2.sendPanel("SRC1", "Push");
    const oldSrcId = h2.getState().srcHolds["1"].timer;
    const split2 = multiWallWorld({ type: "scene", name: "Split2" });
    split2.videowalls.Main.scenes.push("Split2");
    h2.setNhd(split2);
    h2.sendRefresh();
    assert.equal(Object.keys(h2.getState().srcHolds).length, 0, "b5: scene change with same decoder left srcHold");
    assert.equal(h2.tick(800).clear.length, 0, "b5: stale srcHold cleared out1");
    assert.equal(h2.fireTimerUnchecked(oldSrcId).clear.length, 0, "b5: stale srcHold callback fired");

    // Route changes before HOLD_MS -> hold does not clear new source
    const h3 = createHarness(fnNode, { TARGET_SLOTS: 2, SRC_SLOTS: 2 }, splitWorld({ out1: "in1" }));
    h3.sendRefresh();
    h3.sendPanel("SRC1", "Push");
    h3.setNhd(splitWorld({ out1: "in2" }));
    assert.equal(h3.tick(800).clear.length, 0, "b5: hold cleared after display switched to another input");
    assert.equal(h3.sendPanel("SRC1", "Release").route.length, 0, "b5: release after suppressed hold routed");

    // Optimistic pending IN1 held while device reports IN2 -> hold must check device route, not pending
    const h3p = createHarness(fnNode, { TARGET_SLOTS: 2, SRC_SLOTS: 2 }, splitWorld({ out1: "null" }));
    h3p.sendRefresh();
    h3p.sendPanel("SRC1", "Push");
    h3p.sendPanel("SRC1", "Release"); // sets pendingRoutes["1"] = { expected: 1 }
    h3p.sendPanel("SRC1", "Push"); // optimistically lit IN1
    h3p.setNhd(splitWorld({ out1: "in2" }));
    h3p.sendRefresh();
    assert.equal(h3p.tick(800).clear.length, 0, "b5: hold cleared IN2 using optimistic pending IN1");
    assert.equal(h3p.sendPanel("SRC1", "Release").route.length, 0, "b5: release after suppressed pending hold routed");

    // Stale pendingScene / pendingLscreen / pendingRoute callbacks
    const h4 = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4, SRC_SLOTS: 2 }, multiWallWorld());
    h4.sendRefresh();
    h4.sendPanel("W2", "Push");
    h4.sendPanel("SC1", "Push");
    h4.tick(800);
    h4.sendPanel("SC1", "Release");
    const oldPSc = h4.getState().pendingScene.timer;
    h4.sendPanel("SC2", "Push");
    h4.tick(800);
    h4.sendPanel("SC2", "Release");
    assert.equal(h4.fireTimerUnchecked(oldPSc).feedback.length, 0, "b5: stale pendingScene fired");
    assert.equal(h4.getState().pendingScene?.expected, "Split");

    const h5 = createHarness(fnNode, { TARGET_SLOTS: 2, SRC_SLOTS: 2 }, hybridWorld(true, "in1", "null"));
    h5.sendRefresh();
    h5.sendPanel("SRC1", "Push");
    h5.sendPanel("SRC1", "Release");
    const oldPLs = h5.getState().pendingLscreens["Main\0Hybrid_Top"].timer;
    h5.sendPanel("SRC2", "Push");
    h5.sendPanel("SRC2", "Release");
    assert.equal(h5.fireTimerUnchecked(oldPLs).feedback.length, 0, "b5: stale pendingLscreen fired");
    assert.equal(h5.getState().pendingLscreens["Main\0Hybrid_Top"]?.expected, 2);

    h5.sendPanel("TG2", "Push");
    h5.sendPanel("SRC1", "Push");
    h5.sendPanel("SRC1", "Release");
    const oldPRt = h5.getState().pendingRoutes["3"].timer;
    h5.sendPanel("SRC2", "Push");
    h5.sendPanel("SRC2", "Release");
    assert.equal(h5.fireTimerUnchecked(oldPRt).feedback.length, 0, "b5: stale pendingRoute fired");
    assert.equal(h5.getState().pendingRoutes["3"]?.expected, 2);
    checks += 6;
  }

  // 6. Empty walls/inputs, single-wall fallback, shrink clamping, foreign prefix, finalize
  {
    const h = createHarness(fnNode, {}, { online: true, endpoints: { inputs: {}, outputs: {} }, videowalls: {} });
    checkOutputs(h.sendRefresh(), h, null, "b6-empty");
    checkStateInvariants(h, "b6-empty");
    assert.equal(h.sendPanel("W9", "Push").feedback.length, 1, "b6: out-of-range acts as refresh");
    assert.equal(h.sendPanel("W1", "Push", "OTHER").feedback.length, 1, "b6: foreign prefix acts as refresh");

    const h2 = createHarness(fnNode, { TARGET_SLOTS: 2, SRC_SLOTS: 2 }, {
      online: true,
      endpoints: { inputs: { "1": "IN1-A" }, outputs: { "1": "OUT1-A", "2": "OUT2-B" } },
      routes: { video: {} },
      videowallOutputs: { "1": true, "2": true },
      videowalls: { Only: { scenes: ["S1", "S2", "S3"], active: { type: "scene", name: "S1" }, lscreens: {}, outputs: {} } },
    });
    h2.sendRefresh();
    h2.sendPanel("SC_NEXT", "Push");
    assert.equal(h2.getState().scenePage, 1);
    h2.setNhd({
      online: true,
      endpoints: { inputs: { "1": "IN1-A" }, outputs: { "1": "OUT1-A" } },
      routes: { video: {} },
      videowallOutputs: { "1": true },
      videowalls: { Only: { scenes: ["S1"], active: { type: "scene", name: "S1" }, lscreens: {}, outputs: {} } },
    });
    checkOutputs(h2.sendRefresh(), h2, null, "b6-shrink");
    assert.equal(h2.getState().scenePage, 0, "b6: scenePage did not clamp");

    // Removing the currently viewed inactive scene clears viewedScene
    const h3 = createHarness(fnNode, { WALL_SLOTS: 2, SCENE_SLOTS: 2, TARGET_SLOTS: 4, SRC_SLOTS: 2 }, multiWallWorld());
    h3.sendRefresh();
    h3.sendPanel("W2", "Push");
    h3.sendPanel("SC1", "Push"); // Combined (inactive)
    h3.sendPanel("SC1", "Release");
    assert.equal(h3.getState().viewedScene, "Combined");
    h3.setNhd(multiWallWorld({ type: "scene", name: "Split" }, ["Split"]));
    checkOutputs(h3.sendRefresh(), h3, null, "b6-viewed-scene-removed");
    assert.equal(h3.getState().viewedScene, null, "b6: removed viewedScene was not cleared");
    checks += 4;
  }

  return checks;
}

function verify(fnNode, quick = false) {
  const s1 = runSuiteSourceInterleavings(fnNode, quick ? 3 : 4);
  const s2 = runSuiteSceneInterleavings(fnNode, quick ? 3 : 4);
  const s3 = runSuiteHybridInterleavings(fnNode, quick ? 3 : 4);
  const s4 = runSuiteBoundariesAndEdges(fnNode);
  return {
    transitions: s1.transitions + s2.transitions + s3.transitions + s4,
    states: s1.statesVisited + s2.statesVisited + s3.statesVisited,
    suites: { src: s1, scene: s2, hybrid: s3, boundaries: s4 },
  };
}

const t0 = Date.now();
const res = verify(source, false);
const elapsedMs = Date.now() - t0;
console.log(
  `PASS: Checked ${res.transitions} transitions across ${res.states} states ` +
  `(src: ${res.suites.src.transitions}/${res.suites.src.statesVisited}, ` +
  `scene: ${res.suites.scene.transitions}/${res.suites.scene.statesVisited}, ` +
  `hybrid: ${res.suites.hybrid.transitions}/${res.suites.hybrid.statesVisited}, ` +
  `boundaries: ${res.suites.boundaries}) on ${path.relative(repoRoot, componentPath)} in ${elapsedMs} ms`,
);

if (selfTest) {
  const breaks = [
    // I1: pending lifecycle & raw alias
    ["if (activeSceneOf(videowalls[state.pendingScene.wall]) === state.pendingScene.expected) {\n            if (state.pendingScene.timer) clearTimeout(state.pendingScene.timer);\n            state.pendingScene = null;\n        }",
     "if (false) {}"],
    ["if (parseRouteValue(rawSrc).num === entry.expected) {\n            if (entry.timer) clearTimeout(entry.timer);\n            delete state.pendingLscreens[pKey];\n        }",
     "if (false) {}"],
    ["const matches = entry.expected === null\n            ? (actual.num === null && actual.alias === null)\n            : (actual.num === entry.expected);",
     "const matches = actual.num === entry.expected;"],
    ["if (state.pendingScene !== entry) return;", "if (false) return;"],
    ["if (state.pendingLscreens[pKey] !== entry) return;", "if (false) return;"],
    ["if (state.pendingRoutes[key] !== entry) return;", "if (false) return;"],

    // I2: source hold exclusivity (unlit, lscreen, route changed, stale cancel)
    ["if (!entry.litAtPush || liveView.online === false || !liveView.activeTarget || liveView.activeTarget.mode !== \"display\") return;",
     "if (liveView.online === false || !liveView.activeTarget || liveView.activeTarget.mode !== \"display\") return;"],
    ["if (!entry.litAtPush || liveView.online === false || !liveView.activeTarget || liveView.activeTarget.mode !== \"display\") return;\n            if (parseRouteValue(liveView.videoRoutes[\"out\" + liveView.activeTarget.outNum]).num !== entry.inNum) return;",
     "if (!entry.litAtPush || liveView.online === false || !liveView.activeTarget) return;"],
    ["if (parseRouteValue(liveView.videoRoutes[\"out\" + liveView.activeTarget.outNum]).num !== entry.inNum) return;",
     "if (effectiveRouteInfo(liveView.videoRoutes, liveView.online, liveView.activeTarget.outNum).num !== entry.inNum) return;"],
    ["if (!entry.fired && view.currentWall && view.p6Scene && view.activeTarget && view.inKeys.includes(entry.inNum))",
     "if (view.currentWall && view.p6Scene && view.activeTarget && view.inKeys.includes(entry.inNum))"],
    ["reconcileHolds(view);", ""],
    ["if (entry.wall !== view.currentWall || entry.scene !== view.p6Scene || entry.targetKey !== view.activeTarget.selKey || entry.srcPage !== state.srcPage) {",
     "if (false) {"],
    ["if (entry.timer) {\n            clearTimeout(entry.timer);\n            entry.timer = null;\n        }\n        const shownNow = state.shown",
     "const shownNow = state.shown"],
    ["entry.fired = true;\n            if (!entry.litAtPush", "if (!entry.litAtPush"],

    // I3: feedback completeness, active scene on P4, hold to recall on P5, hold: clear only on lit display
    ["text2: online === false ? \"Offline\" : (wallActive || \"No active scene\"),",
     "text2: online === false ? \"Offline\" : (p6Scene || \"No active scene\"),"],
    ["text2: online === false ? \"Offline\" : (isActive ? \"Active\" : \"hold to recall\"),",
     "text2: online === false ? \"Offline\" : (currentWall || \"\"),"],
    ["litIn: targetVisible && online !== false ? activeTarget.srcNum : null,",
     "litIn: activeTarget && online !== false ? activeTarget.srcNum : null,"],
    ["else if (isLit && activeTarget.mode === \"display\") {\n            text2 = \"hold: clear\";\n        }",
     "else if (isLit) {\n            text2 = \"hold: clear\";\n        }"],
    ["{ status: page > 0 ? 1 : 2, text1: \"\", text2, value: \"\" }",
     "{ status: page > 0 ? 1 : 2, text1: \"PREV\", text2, value: \"\" }"],
    ["const empty = () => ({ status: 3, text1: \"\", text2: \"\", value: \"\" });",
     "const empty = () => ({ status: 0, text1: \"\", text2: \"\", value: \"\" });"],
    ["if (nav && nav.path === path) payload.page = nav.page;", "if (nav) payload.page = nav.page;"],

    // I4 & I7: grounded paging & covered decoders
    ["return Math.max(0, Math.min(page, pages - 1));", "return Math.max(0, Math.min(page, pages));"],
    ["if (covered.has(num)) continue;", ""],
    ["status: isActive ? 2 : 1,", "status: scene === activeScene ? 2 : 1,"],

    // I5: finalize timer hygiene
    ["if (entry && entry.timer) clearTimeout(entry.timer);\n            }\n            state[mapName] = {};",
     "}\n            state[mapName] = {};", "finalize"],
    ["if (state.pendingScene && state.pendingScene.timer) clearTimeout(state.pendingScene.timer);", "", "finalize"],
    ["if (entry && entry.timer) clearTimeout(entry.timer);\n        }\n        state[group] = {};",
     "}\n        state[group] = {};", "finalize"],

    // I6: P5 scene hold/tap semantics & _SCENES cleanup
    ["if (!sceneHoldMatchesView(slot, state.sceneHolds[slot], view)) {", "if (false) {"],
    ["state.viewedScene = null;\n            state.targetPage = 0;", "state.targetPage = 0;"],
    ["if (isScenes) {\n    clearAllHolds();", "if (isScenes) {"],
    ["            clearHoldMap(\"srcHolds\"); // a new route replaces any other source still being held on this target\n", ""],
    ["state.viewedScene = entry.scene === wallActive ? null : entry.scene;", "state.viewedScene = null;"],
    ["setPendingScene(liveView.currentWall, entry.scene);\n            emitFeedback({ scene: { wall: liveView.currentWall, scene: entry.scene } }, null);",
     "emitFeedback(null, null);"],
    // I4: viewedScene removed cleanup
    ["if (state.viewedScene !== null && !scenes.includes(state.viewedScene)) {\n        state.viewedScene = null;\n    }",
     ""],
    // I6: wall tap resets viewedScene
    ["state.selectedWall = wall;\n    state.viewedScene = null;",
     "state.selectedWall = wall;"],
    // I6: scene tap cancels other sceneHolds
    ["state.selectedTarget = null;\n            clearAllHolds();\n            emitFeedback(null, { path: pathPrefix + \"_SC\" + sceneSlot, page: routePage });",
     "state.selectedTarget = null;\n            clearHoldMap(\"srcHolds\");\n            emitFeedback(null, { path: pathPrefix + \"_SC\" + sceneSlot, page: routePage });"],
  ];

  const t1 = Date.now();
  for (const [from, to, part = "func"] of breaks) {
    assert.ok(source[part].includes(from), `stale break in ${part}: ${from.slice(0, 70)}`);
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
    assert.ok(caught, `missed deliberate break in ${part}: ${from.slice(0, 70)}`);
  }
  console.log(`PASS: ${breaks.length} deliberate breaks caught in ${Date.now() - t1} ms`);
}
