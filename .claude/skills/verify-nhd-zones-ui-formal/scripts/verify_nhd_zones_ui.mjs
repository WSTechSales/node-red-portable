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
  : path.join(repoRoot, "components/nhd-zones-ui.json");

const flow = JSON.parse(fs.readFileSync(componentPath, "utf8"));
const source = flow.find((n) => n.id === "avcomp_nzu_fn");
if (!source) {
  console.error(`FAIL: Node avcomp_nzu_fn not found in ${componentPath}`);
  process.exit(1);
}

const DEFAULT_CFG = {
  ZONE_SLOTS: 4,
  DISP_SLOTS: 4,
  SRC_SLOTS: 6,
  HOLD_MS: 800,
  EXPECT_TIMEOUT_MS: 8000,
  PREFIX: "nhd",
  PATH_PREFIX: "NHD_Z",
  ZONES_PAGE: "P3",
  DISPLAYS_PAGE: "P9",
  EXCLUDE_OUTPUTS: "",
};

const ALL_ZONE_KEY = "__all__";
const GROUP_KEY_PREFIX = "group:";

function clone(v) {
  return v === undefined ? undefined : structuredClone(v);
}

function isPlainObject(v) {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function asObject(v) {
  return isPlainObject(v) ? v : {};
}

function wallMembershipKnown(nhd) {
  if (isPlainObject(nhd.videowallOutputs)) return true;
  const walls = Object.values(asObject(nhd.videowalls));
  return walls.length > 0 && walls.every((w) =>
    isPlainObject(w) && (isPlainObject(w.outputs) || isPlainObject(w.lscreenOutputs)),
  );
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

function parseOutputNum(raw) {
  if (typeof raw === "string") {
    const m = /^out([1-9]\d*)$/i.exec(raw);
    return m ? Number(m[1]) : null;
  }
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return raw;
  return null;
}

function excludedSet(nhd, manualStr) {
  const excluded = new Set(
    String(manualStr || "")
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isSafeInteger(n) && n > 0),
  );
  for (const wall of Object.values(asObject(nhd.videowalls))) {
    if (!wall || typeof wall !== "object") continue;
    for (const n of sortedNumericKeys(wall.outputs)) excluded.add(n);
    for (const key of Object.keys(asObject(wall.lscreenOutputs))) {
      for (const n of sortedNumericKeys(wall.lscreenOutputs[key])) excluded.add(n);
    }
  }
  for (const n of sortedNumericKeys(nhd.videowallOutputs)) excluded.add(n);
  return excluded;
}

function expectedViewFor(nhd, state, cfg) {
  const inputs = asObject(nhd.endpoints && nhd.endpoints.inputs);
  const outputs = asObject(nhd.endpoints && nhd.endpoints.outputs);
  const videoRoutes = asObject(nhd.routes && nhd.routes.video);
  const displayPower = asObject(nhd.displayPower);
  const groups = asObject(nhd.groups);
  const online = nhd.online;
  const wallsKnown = wallMembershipKnown(nhd);
  const excluded = excludedSet(nhd, cfg.EXCLUDE_OUTPUTS);
  const inKeys = sortedNumericKeys(inputs);
  const allOutKeys = wallsKnown ? sortedNumericKeys(outputs).filter((n) => !excluded.has(n)) : [];

  const zones = [{ key: ALL_ZONE_KEY, label: "All Displays", outNums: allOutKeys }];
  if (wallsKnown) {
    for (const name of Object.keys(groups).sort()) {
      const list = Array.isArray(groups[name]) ? groups[name] : [];
      const seen = new Set();
      const outNums = [];
      for (const item of list) {
        const num = parseOutputNum(item);
        if (num === null || excluded.has(num) || outputs[String(num)] === undefined || seen.has(num)) continue;
        seen.add(num);
        outNums.push(num);
      }
      if (outNums.length > 0) {
        zones.push({ key: GROUP_KEY_PREFIX + name, label: name, outNums });
      }
    }
  }
  const activeZone = zones.find((z) => z.key === state.selectedZone) || zones[0];
  const dispItems = [{ kind: "whole", outNum: null, label: "Whole zone" }];
  for (const num of activeZone.outNums) {
    dispItems.push({ kind: "display", outNum: num });
  }
  const targetOutputs = (state.page === "displays" && state.selectedDisplay !== null)
    ? [state.selectedDisplay]
    : activeZone.outNums;
  return { inputs, outputs, videoRoutes, displayPower, online, wallsKnown, excluded, inKeys, zones, activeZone, dispItems, targetOutputs };
}

function effRoute(videoRoutes, state, online, outNum) {
  const p = state.pendingRoutes[String(outNum)];
  if (online !== false && p !== undefined) return p.expected;
  return parseRouteInput(videoRoutes["out" + outNum]);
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
      throw new Error("nhd-zones-ui must never write global context");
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
    const out = { route: [], clear: [], dispOn: [], dispOff: [], feedback: [], statusMsg: [], statuses };
    for (const arr of sent) {
      if (!Array.isArray(arr)) continue;
      if (arr[0]) out.route.push(arr[0]);
      if (arr[1]) out.clear.push(arr[1]);
      if (arr[2]) out.dispOn.push(arr[2]);
      if (arr[3]) out.dispOff.push(arr[3]);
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
      const merged = { route: [], clear: [], dispOn: [], dispOff: [], feedback: [], statusMsg: [], statuses: [] };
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
        merged.route.push(...o.route);
        merged.clear.push(...o.clear);
        merged.dispOn.push(...o.dispOn);
        merged.dispOff.push(...o.dispOff);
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
      for (const [k, v] of Object.entries(s.zoneHolds || {})) {
        if (v && v.timer === t.id) return `zHold:${k}:${v.zoneKey}`;
      }
      for (const [k, v] of Object.entries(s.srcHolds || {})) {
        if (v && v.timer === t.id) return `sHold:${k}:in${v.inNum}`;
      }
      for (const [k, v] of Object.entries(s.pendingRoutes || {})) {
        if (v && v.timer === t.id) return `pRt:${k}=${v.expected}`;
      }
      for (const [k, v] of Object.entries(s.pendingPower || {})) {
        if (v && v.timer === t.id) return `pPwr:${k}=${v.expected}`;
      }
      return "orphan";
    },
    stateKey() {
      const s = store.get("state") || {};
      const zH = {};
      for (const [k, v] of Object.entries(s.zoneHolds || {}).sort()) {
        zH[k] = { z: v.zoneKey, f: v.fired, t: Boolean(v.timer) };
      }
      const sH = {};
      for (const [k, v] of Object.entries(s.srcHolds || {}).sort()) {
        sH[k] = { i: v.inNum, l: v.litAtPush, f: v.fired, t: Boolean(v.timer) };
      }
      const pRt = {};
      for (const [k, v] of Object.entries(s.pendingRoutes || {}).sort()) pRt[k] = v.expected;
      const pPwr = {};
      for (const [k, v] of Object.entries(s.pendingPower || {}).sort()) pPwr[k] = v.expected;
      return JSON.stringify({
        s: [s.page, s.selectedZone, s.selectedDisplay, s.zonePage, s.dispPage, s.srcPage, zH, sH, pRt, pPwr],
        n: nhd,
      });
    },
  };
}

function normalizeOutNums(output) {
  if (typeof output === "number") return [output];
  if (Array.isArray(output)) return [...output];
  return [];
}

function checkFeedback(fbArr, h, expectedNav, label) {
  const cfg = h.cfg;
  const s = h.getState();
  const v = expectedViewFor(h.getNhd(), s, cfg);
  const pfx = cfg.PATH_PREFIX + "_";
  const byPath = new Map();

  for (const item of fbArr) {
    assert.ok(item && typeof item.path === "string" && item.path.startsWith(pfx), `${label}: bad fb path`);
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
        `${label}: unexpected page nav on ${item.path}: ${JSON.stringify(p.page)}`,
      );
    }
    byPath.set(item.path, p);
  }
  if (expectedNav) {
    const target = byPath.get(expectedNav.path);
    assert.ok(target && target.page === expectedNav.page, `${label}: missing expected nav ${JSON.stringify(expectedNav)}`);
  }

  const arrowChecks = [
    ["Z_PREV", "Z_NEXT", s.zonePage, Math.max(1, Math.ceil(v.zones.length / cfg.ZONE_SLOTS))],
    ["D_PREV", "D_NEXT", s.dispPage, Math.max(1, Math.ceil(v.dispItems.length / cfg.DISP_SLOTS))],
    ["SRC_PREV", "SRC_NEXT", s.srcPage, Math.max(1, Math.ceil(v.inKeys.length / cfg.SRC_SLOTS))],
  ];
  for (const [prev, next, page, pages] of arrowChecks) {
    assert.ok(page >= 0 && page < pages, `${label}: page OOB for ${prev}`);
    const pp = byPath.get(pfx + prev);
    const np = byPath.get(pfx + next);
    assert.ok(pp && np, `${label}: missing arrows ${prev}/${next}`);
    assert.equal(pp.text1, "", `${label}: ${prev} text1 must be blank`);
    assert.equal(np.text1, "", `${label}: ${next} text1 must be blank`);
    assert.equal(pp.text2, `${page + 1}/${pages}`, `${label}: ${prev} text2 wrong`);
    assert.equal(np.text2, `${page + 1}/${pages}`, `${label}: ${next} text2 wrong`);
    assert.equal(pp.status, page > 0 ? 1 : 2, `${label}: ${prev} status wrong`);
    assert.equal(np.status, page < pages - 1 ? 1 : 2, `${label}: ${next} status wrong`);
  }

  // I3 + I4 + I6: Zone cards
  for (let slot = 1; slot <= cfg.ZONE_SLOTS; slot++) {
    const p = byPath.get(pfx + "Z" + slot);
    assert.ok(p, `${label}: missing Z${slot}`);
    assert.ok([1, 2, 3].includes(p.status), `${label}: Z${slot} invalid status ${p.status}`);
    const z = v.zones[s.zonePage * cfg.ZONE_SLOTS + (slot - 1)];
    if (!z) {
      assert.equal(p.status, 3, `${label}: empty Z${slot} must be status 3`);
      assert.equal(p.text1, "", `${label}: empty Z${slot} text1 must be blank`);
      assert.equal(p.text2, "", `${label}: empty Z${slot} text2 must be blank`);
    } else {
      assert.equal(p.text1, z.label, `${label}: Z${slot} label mismatch`);
      if (s.zonePage === 0 && slot === 1) assert.equal(p.text1, "All Displays", `${label}: All Displays must be first`);
      for (const outNum of z.outNums) {
        assert.ok(!v.excluded.has(outNum), `${label}: I6 violated — excluded decoder ${outNum} in zone ${z.label}`);
      }
      assert.equal(p.status, v.online !== false && z.key === v.activeZone.key ? 2 : 1, `${label}: Z${slot} status`);
    }
  }

  // I3 + I4 + I6: Display cards
  for (let slot = 1; slot <= cfg.DISP_SLOTS; slot++) {
    const p = byPath.get(pfx + "D" + slot);
    assert.ok(p, `${label}: missing D${slot}`);
    assert.ok([1, 2, 3].includes(p.status), `${label}: D${slot} invalid status ${p.status}`);
    const d = v.dispItems[s.dispPage * cfg.DISP_SLOTS + (slot - 1)];
    if (!d) {
      assert.equal(p.status, 3, `${label}: empty D${slot} must be status 3`);
      assert.equal(p.text1, "", `${label}: empty D${slot} text1 must be blank`);
    } else if (d.kind === "whole") {
      assert.equal(p.text1, "Whole zone", `${label}: Whole zone must be first`);
      assert.equal(p.status, v.online !== false && s.selectedDisplay === null ? 2 : 1, `${label}: Whole zone status`);
    } else {
      assert.ok(!v.excluded.has(d.outNum), `${label}: I6 violated — excluded decoder ${d.outNum} in displays list`);
      assert.equal(p.status, v.online !== false && s.selectedDisplay === d.outNum ? 2 : 1, `${label}: D${slot} status`);
    }
  }

  // I3: Source cards with lit counts and hold: clear
  const total = v.targetOutputs.length;
  for (let slot = 1; slot <= cfg.SRC_SLOTS; slot++) {
    const p = byPath.get(pfx + "SRC" + slot);
    assert.ok(p, `${label}: missing SRC${slot}`);
    assert.ok([1, 2, 3].includes(p.status), `${label}: SRC${slot} invalid status ${p.status}`);
    const inNum = v.inKeys[s.srcPage * cfg.SRC_SLOTS + (slot - 1)];
    if (inNum === undefined) {
      assert.equal(p.status, 3, `${label}: empty SRC${slot} must be status 3`);
      assert.equal(p.text1, "", `${label}: empty SRC${slot} text1 must be blank`);
    } else {
      let matching = 0;
      for (const outNum of v.targetOutputs) {
        if (effRoute(v.videoRoutes, s, v.online, outNum) === inNum) matching++;
      }
      const lit = v.online !== false && matching > 0;
      assert.equal(p.status, lit ? 2 : 1, `${label}: SRC${slot} lit status`);
      if (v.online === false) {
        assert.equal(p.text2, "Offline", `${label}: offline SRC${slot} must say Offline`);
      } else if (lit) {
        assert.ok(p.text2.includes("hold: clear"), `${label}: lit SRC${slot} must say hold: clear, got ${p.text2}`);
        if (total > 1) {
          assert.ok(p.text2.includes(`on ${matching} of ${total}`), `${label}: lit SRC${slot} missing count, got ${p.text2}`);
        }
      } else {
        assert.equal(p.text2, `IN${inNum}`, `${label}: unlit SRC${slot} text2 mismatch`);
      }
    }
  }

  // Power buttons
  for (const name of ["DISP_ON", "DISP_OFF", "ZONE_ON", "ZONE_OFF"]) {
    const p = byPath.get(pfx + name);
    assert.ok(p, `${label}: missing ${name}`);
    assert.ok(p.status === 1 || p.status === 2, `${label}: ${name} invalid status ${p.status}`);
    if (v.online === false) {
      assert.equal(p.status, 1, `${label}: offline ${name} must be status 1`);
      assert.equal(p.text2, "Offline", `${label}: offline ${name} must say Offline`);
    }
  }

  assert.equal(byPath.size, 10 + cfg.ZONE_SLOTS + cfg.DISP_SLOTS + cfg.SRC_SLOTS, `${label}: wrong feedback count`);
}

function checkStateInvariants(h, label) {
  // I8: single context key, zero global writes
  assert.deepEqual(h.getStoreKeys(), ["state"], `${label}: I8 violated — context keys ${JSON.stringify(h.getStoreKeys())}`);
  assert.equal(h.getGlobalWrites(), 0, `${label}: I8 violated — global write`);

  // I5: 1:1 active timer correspondence
  const s = h.getState();
  const expectedIds = new Set();
  for (const group of ["zoneHolds", "srcHolds"]) {
    for (const [slot, entry] of Object.entries(s[group] || {})) {
      if (!entry.fired) {
        assert.ok(entry.timer, `${label}: I5 violated — unfired ${group}[${slot}] missing timer`);
        expectedIds.add(entry.timer);
      } else {
        assert.equal(entry.timer, null, `${label}: I5 violated — fired ${group}[${slot}] still has timer`);
      }
    }
  }
  for (const group of ["pendingRoutes", "pendingPower"]) {
    for (const [k, entry] of Object.entries(s[group] || {})) {
      assert.ok(entry && entry.timer, `${label}: I5 violated — ${group}[${k}] missing timer`);
      expectedIds.add(entry.timer);
    }
  }
  const active = h.activeTimers();
  const activeIds = new Set(active.map((t) => t.id));
  assert.equal(activeIds.size, expectedIds.size, `${label}: I5 violated — active timers ${activeIds.size} != ${expectedIds.size}`);
  for (const id of expectedIds) assert.ok(activeIds.has(id), `${label}: I5 violated — state points to dead timer ${id}`);
  for (const t of active) assert.notEqual(h.timerDescriptor(t), "orphan", `${label}: I5 violated — orphan timer ${t.id}`);

  // I4: page bounds
  const v = expectedViewFor(h.getNhd(), s, h.cfg);
  assert.ok(s.zonePage >= 0 && s.zonePage < Math.max(1, Math.ceil(v.zones.length / h.cfg.ZONE_SLOTS)), `${label}: zonePage OOB`);
  assert.ok(s.dispPage >= 0 && s.dispPage < Math.max(1, Math.ceil(v.dispItems.length / h.cfg.DISP_SLOTS)), `${label}: dispPage OOB`);
  assert.ok(s.srcPage >= 0 && s.srcPage < Math.max(1, Math.ceil(v.inKeys.length / h.cfg.SRC_SLOTS)), `${label}: srcPage OOB`);
}

function checkOutputs(out, h, expectedNav, label) {
  for (const fb of out.feedback) checkFeedback(fb, h, expectedNav, label);
  const v = expectedViewFor(h.getNhd(), h.getState(), h.cfg);
  for (const msg of out.route) {
    assert.ok(Number.isSafeInteger(msg.input) && v.inKeys.includes(msg.input), `${label}: invalid route input`);
    assert.equal(msg.stream, "all", `${label}: route stream must be all`);
    const nums = normalizeOutNums(msg.output);
    assert.ok(nums.length > 0, `${label}: I4 violated — empty route output`);
    assert.equal(typeof msg.output === "number", nums.length === 1, `${label}: I4 violated — wrong output shape`);
    for (const n of nums) assert.ok(!v.excluded.has(n), `${label}: I6 violated — routed excluded decoder ${n}`);
  }
  for (const msg of out.clear) {
    assert.equal(msg.stream, "all", `${label}: clear stream must be all`);
    const nums = normalizeOutNums(msg.output);
    assert.ok(nums.length > 0, `${label}: I4 violated — empty clear output`);
    assert.equal(typeof msg.output === "number", nums.length === 1, `${label}: I4 violated — wrong output shape`);
    for (const n of nums) assert.ok(!v.excluded.has(n), `${label}: I6 violated — cleared excluded decoder ${n}`);
  }
  for (const msg of [...out.dispOn, ...out.dispOff]) {
    const nums = normalizeOutNums(msg.output);
    assert.ok(nums.length > 0, `${label}: I4 violated — empty power output`);
    assert.equal(typeof msg.output === "number", nums.length === 1, `${label}: I4 violated — wrong output shape`);
    for (const n of nums) assert.ok(!v.excluded.has(n), `${label}: I6 violated — powered excluded decoder ${n}`);
  }
}

function checkIdleAfterFinalize(h, label) {
  h.finalize();
  assert.equal(h.activeTimers().length, 0, `${label}: I5 violated — finalize left active timer(s)`);
  const s = h.getState();
  for (const group of ["zoneHolds", "srcHolds", "pendingRoutes", "pendingPower"]) {
    assert.equal(Object.keys(s[group] || {}).length, 0, `${label}: I5 violated — finalize left ${group}`);
  }
}

// ---------- Suite 1: Source hold / tap / clear / unlit / timeout / paging ----------
function zonesWorld(routes = { out1: "in1", out2: "null" }, power = { out1: "on", out2: "standby" }, online = true) {
  return {
    online,
    endpoints: {
      inputs: { "1": "IN1-Media", "2": "IN2-Laptop", "3": "IN3-Cam" },
      outputs: { "1": "OUT1-A", "2": "OUT2-B", "3": "OUT3-Wall" },
    },
    groups: { Lobby: ["out1", "out2", "out3"], Patio: ["out2"] },
    videowalls: {
      Main: {
        scenes: ["Split"],
        active: { type: "scene", name: "Split" },
        outputs: { "3": true },
        lscreenOutputs: {},
      },
    },
    routes: { video: { ...routes } },
    displayPower: { ...power },
  };
}

function runSuiteSourceInterleavings(fnNode, maxDepth = 4) {
  let transitions = 0;
  let statesVisited = 0;
  const visited = new Set();

  function replay(trace) {
    const h = createHarness(fnNode, { ZONE_SLOTS: 2, DISP_SLOTS: 2, SRC_SLOTS: 2 }, zonesWorld());
    h.sendRefresh();
    const tracker = { src: {} };
    for (let i = 0; i < trace.length; i++) {
      const act = trace[i];
      const label = `src-trace[${i}] ${JSON.stringify(act)}`;
      const pRtBefore = clone(h.getState().pendingRoutes);
      const prevTimers = new Map(h.activeTimers().map((t) => [t.id, h.timerDescriptor(t)]));
      let out;
      if (act.type === "panel") {
        if ((act.suffix === "SRC1" || act.suffix === "SRC2") && act.event === "Push") {
          const slot = Number(act.suffix.slice(3));
          const v = expectedViewFor(h.getNhd(), h.getState(), h.cfg);
          const inNum = v.inKeys[h.getState().srcPage * h.cfg.SRC_SLOTS + (slot - 1)];
          const lit = v.online !== false && v.targetOutputs.some((n) => effRoute(v.videoRoutes, h.getState(), v.online, n) === inNum);
          tracker.src[slot] = { lit, cleared: false };
        }
        out = h.sendPanel(act.suffix, act.event);
        if ((act.suffix === "SRC1" || act.suffix === "SRC2") && act.event === "Release") {
          const slot = Number(act.suffix.slice(3));
          const rec = tracker.src[slot];
          delete tracker.src[slot];
          if (rec && rec.cleared) {
            assert.equal(out.route.length, 0, `${label}: I2 violated — Release after source hold emitted route`);
          }
          if (out.route.length > 0) {
            assert.equal(out.clear.length, 0, `${label}: I2 violated — single Release emitted both route and clear`);
          }
        }
        checkOutputs(out, h, null, label);
      } else if (act.type === "refresh") {
        h.setNhd(zonesWorld(act.routes));
        out = h.sendRefresh("nhd.routes");
        for (const [k, entry] of Object.entries(pRtBefore || {})) {
          if (parseRouteInput(act.routes["out" + k]) === entry.expected) {
            assert.equal(h.getState().pendingRoutes[k], undefined, `${label}: I1 violated — matching route did not clear pending`);
          } else {
            assert.ok(h.getState().pendingRoutes[k], `${label}: I1 violated — differing route cleared pending`);
          }
        }
        checkOutputs(out, h, null, label);
      } else if (act.type === "timer") {
        const desc = prevTimers.get(act.id);
        out = h.fireTimer(act.id);
        if (desc?.startsWith("sHold:")) {
          const slot = Number(desc.split(":")[1]);
          const rec = tracker.src[slot];
          if (rec) rec.cleared = true;
          assert.equal(out.route.length, 0, `${label}: I2 violated — source hold emitted route`);
          if (rec && !rec.lit) {
            assert.equal(out.clear.length, 0, `${label}: I2 violated — hold on unlit source emitted clear`);
          }
        } else if (desc?.startsWith("pRt:")) {
          const k = desc.slice(4).split("=")[0];
          assert.equal(h.getState().pendingRoutes[k], undefined, `${label}: I1 violated — pendingRoute timeout did not clear`);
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
      checkIdleAfterFinalize(h, "src-finalize");
      return;
    }
    const acts = [
      { type: "panel", suffix: "SRC1", event: "Push" },
      { type: "panel", suffix: "SRC1", event: "Release" },
      { type: "panel", suffix: "SRC2", event: "Push" },
      { type: "panel", suffix: "SRC2", event: "Release" },
      { type: "panel", suffix: "SRC_NEXT", event: "Push" },
      { type: "refresh", routes: { out1: "in2", out2: "in2" } },
      { type: "refresh", routes: { out1: "null", out2: "null" } },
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

// ---------- Suite 2: Zone hold / tap / P9 / Display vs Zone power / Back ----------
function runSuiteZoneAndPowerInterleavings(fnNode, maxDepth = 4) {
  let transitions = 0;
  let statesVisited = 0;
  const visited = new Set();

  function replay(trace) {
    const h = createHarness(fnNode, { ZONE_SLOTS: 3, DISP_SLOTS: 3, SRC_SLOTS: 2 }, zonesWorld());
    h.sendRefresh();
    for (let i = 0; i < trace.length; i++) {
      const act = trace[i];
      const label = `zone-trace[${i}] ${JSON.stringify(act)}`;
      const pPwrBefore = clone(h.getState().pendingPower);
      const prevTimers = new Map(h.activeTimers().map((t) => [t.id, h.timerDescriptor(t)]));
      let out;
      let expectedNav = null;
      if (act.type === "panel") {
        const sBefore = clone({ page: h.getState().page, selectedDisplay: h.getState().selectedDisplay });
        out = h.sendPanel(act.suffix, act.event);
        if (act.suffix === "BACK" && act.event === "Push") {
          assert.equal(h.getState().page, "zones", `${label}: I7 violated — BACK did not reset page`);
          assert.equal(h.getState().selectedDisplay, null, `${label}: I7 violated — BACK did not reset selectedDisplay`);
          assert.equal(Object.keys(h.getState().srcHolds).length, 0, `${label}: I2 violated — BACK left srcHolds`);
        }
        if (act.suffix === "ZONE_OFF" && act.event === "Push") {
          const v = expectedViewFor(h.getNhd(), h.getState(), h.cfg);
          const nums = normalizeOutNums(out.dispOff[0]?.output);
          assert.deepEqual(nums, v.activeZone.outNums, `${label}: I7 violated — ZONE_OFF did not target whole zone`);
        }
        if (act.suffix === "DISP_ON" && act.event === "Push") {
          const v = expectedViewFor(h.getNhd(), h.getState(), h.cfg);
          const expected = (sBefore.page === "displays" && sBefore.selectedDisplay !== null)
            ? [sBefore.selectedDisplay]
            : v.activeZone.outNums;
          assert.deepEqual(normalizeOutNums(out.dispOn[0]?.output), expected, `${label}: I7 violated — DISP_ON target mismatch`);
        }
        checkOutputs(out, h, expectedNav, label);
      } else if (act.type === "refresh") {
        h.setNhd(zonesWorld({ out1: "in1", out2: "null" }, act.power, act.online));
        out = h.sendRefresh("nhd.displayPower");
        for (const [k, entry] of Object.entries(pPwrBefore || {})) {
          if (act.power["out" + k] === entry.expected) {
            assert.equal(h.getState().pendingPower[k], undefined, `${label}: I1 violated — matching power did not clear pending`);
          } else {
            assert.ok(h.getState().pendingPower[k], `${label}: I1 violated — differing power cleared pending`);
          }
        }
        checkOutputs(out, h, null, label);
      } else if (act.type === "timer") {
        const desc = prevTimers.get(act.id);
        out = h.fireTimer(act.id);
        if (desc?.startsWith("zHold:")) {
          const slot = desc.split(":")[1];
          expectedNav = { path: `NHD_Z_Z${slot}`, page: "P9" };
          assert.equal(h.getState().page, "displays", `${label}: I2 violated — zone hold did not enter displays page`);
          assert.equal(h.getState().selectedDisplay, null, `${label}: I2 violated — zone hold did not select Whole zone`);
        } else if (desc?.startsWith("pPwr:")) {
          const k = desc.slice(5).split("=")[0];
          assert.equal(h.getState().pendingPower[k], undefined, `${label}: I1 violated — pendingPower timeout did not clear`);
        }
        checkOutputs(out, h, expectedNav, label);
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
      checkIdleAfterFinalize(h, "zone-finalize");
      return;
    }
    const acts = [
      { type: "panel", suffix: "Z2", event: "Push" },
      { type: "panel", suffix: "Z2", event: "Release" },
      { type: "panel", suffix: "D3", event: "Push" },
      { type: "panel", suffix: "DISP_ON", event: "Push" },
      { type: "panel", suffix: "ZONE_OFF", event: "Push" },
      { type: "panel", suffix: "BACK", event: "Push" },
      { type: "refresh", power: { out1: "on", out2: "on" }, online: true },
      { type: "refresh", power: { out1: "standby", out2: "standby" }, online: false },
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

// ---------- Suite 3: Exact timing boundaries & edge worlds ----------
function runSuiteBoundariesAndEdges(fnNode) {
  let checks = 0;

  // 1. Exact HOLD_MS (799 ms tap vs 800 ms hold) & EXPECT_TIMEOUT_MS (7999 vs 8000)
  {
    const h = createHarness(fnNode, { HOLD_MS: 800, EXPECT_TIMEOUT_MS: 8000 }, zonesWorld({ out1: "in1", out2: "null" }));
    checkOutputs(h.sendRefresh(), h, null, "b1-init");
    h.sendPanel("SRC1", "Push");
    assert.equal(h.tick(799).clear.length, 0, "b1: source hold fired at 799 ms");
    const rel = h.sendPanel("SRC1", "Release");
    assert.equal(rel.route.length, 1, "b1: release at 799 ms must route");
    assert.equal(rel.clear.length, 0, "b1: release at 799 ms must not clear");
    assert.equal(h.tick(100).clear.length, 0, "b1: cancelled source hold fired");
    h.tick(7899);
    assert.ok(h.getState().pendingRoutes["1"], "b1: pendingRoute expired early");
    const exp = h.tick(1);
    assert.equal(h.getState().pendingRoutes["1"], undefined, "b1: pendingRoute did not expire at 8000 ms");
    assert.equal(h.getState().pendingRoutes["2"], undefined, "b1: pendingRoute[2] did not expire at 8000 ms");
    assert.equal(h.activeTimers().length, 0, "b1: timer leaked after timeout");
    assert.equal(exp.feedback.length, 2, "b1: expected feedback for both expired pending routes");
    checkOutputs({ ...exp, feedback: [exp.feedback.at(-1)] }, h, null, "b1-timeout");

    // Zone hold 799 vs 800
    h.sendPanel("Z2", "Push");
    assert.equal(h.tick(799).feedback.length, 0, "b1: zone hold fired at 799 ms");
    const zrel = h.sendPanel("Z2", "Release");
    checkOutputs(zrel, h, null, "b1-zone-tap");
    h.sendPanel("Z2", "Push");
    const zheld = h.tick(800);
    checkOutputs(zheld, h, { path: "NHD_Z_Z2", page: "P9" }, "b1-zone-hold");
    assert.equal(h.sendPanel("Z2", "Release").feedback.length, 0, "b1: release after zone hold emitted");
    checkStateInvariants(h, "b1-end");
    checkIdleAfterFinalize(h, "b1-finalize");
    checks += 6;
  }

  // 2. Unlit source pushed -> becomes lit externally while held -> hold still does NOTHING (litAtPush)
  {
    const h = createHarness(fnNode, { HOLD_MS: 800 }, zonesWorld({ out1: "null", out2: "null" }));
    h.sendRefresh();
    h.sendPanel("SRC1", "Push");
    h.setNhd(zonesWorld({ out1: "in1", out2: "null" }));
    h.sendRefresh("nhd.routes");
    const held = h.tick(800);
    assert.equal(held.clear.length, 0, "b2: unlit-at-push source emitted clear after external route");
    const rel = h.sendPanel("SRC1", "Release");
    assert.equal(rel.route.length, 0, "b2: release after unlit hold emitted route");
    checkStateInvariants(h, "b2-end");
    checks += 2;
  }

  // 3. Lit source pushed -> unrouted externally before HOLD_MS -> hold does not clear
  {
    const h = createHarness(fnNode, { HOLD_MS: 800 }, zonesWorld({ out1: "in1", out2: "null" }));
    h.sendRefresh();
    h.sendPanel("SRC1", "Push");
    h.setNhd(zonesWorld({ out1: "null", out2: "null" }));
    h.sendRefresh("nhd.routes");
    assert.equal(h.tick(800).clear.length, 0, "b3: cleared source that is no longer lit");
    assert.equal(h.sendPanel("SRC1", "Release").route.length, 0, "b3: routed on release after hold");
    checks += 2;
  }

  // 4. Wall decoder exclusion (outputs, lscreenOutputs, videowallOutputs, EXCLUDE_OUTPUTS) and __all__ collision
  {
    const world = {
      online: true,
      endpoints: {
        inputs: { "1": "IN1-A" },
        outputs: { "1": "OUT1", "2": "OUT2", "3": "OUT3", "4": "OUT4", "5": "OUT5" },
      },
      groups: { WallOnly: ["out2", "out3", "out4"], __all__: ["out1"], Mixed: ["out1", "out2", "out5"] },
      videowalls: {
        Main: {
          scenes: ["Split"],
          active: { type: "scene", name: "Split" },
          outputs: { "2": true },
          lscreenOutputs: { Combined_Full: { "3": true } },
        },
      },
      videowallOutputs: { "4": true },
      routes: { video: {} },
    };
    const h = createHarness(fnNode, { EXCLUDE_OUTPUTS: "5" }, world);
    const o = h.sendRefresh();
    checkOutputs(o, h, null, "b4-excl");
    const v = expectedViewFor(h.getNhd(), h.getState(), h.cfg);
    assert.deepEqual(v.zones.map((z) => z.label), ["All Displays", "Mixed", "__all__"]);
    assert.deepEqual(v.zones[0].outNums, [1]);
    assert.deepEqual(v.zones[1].outNums, [1]);
    checkStateInvariants(h, "b4-end");
    checks += 2;
  }

  // 5. Superseded timers & stale queued callbacks (defensive guards)
  {
    const h = createHarness(fnNode, { HOLD_MS: 800, EXPECT_TIMEOUT_MS: 8000 }, zonesWorld({ out1: "in1", out2: "null" }));
    h.sendRefresh();
    h.sendPanel("SRC1", "Push");
    h.sendPanel("SRC1", "Release"); // pendingRoute out1=1
    const oldRt = h.getState().pendingRoutes["1"].timer;
    h.sendPanel("SRC2", "Push");
    h.sendPanel("SRC2", "Release"); // supersede out1=2
    assert.notEqual(h.getState().pendingRoutes["1"].timer, oldRt);
    assert.equal(h.fireTimerUnchecked(oldRt).feedback.length, 0, "b5: stale pendingRoute fired");
    assert.equal(h.getState().pendingRoutes["1"]?.expected, 2);

    h.sendPanel("DISP_ON", "Push");
    const oldPwr = h.getState().pendingPower["1"].timer;
    h.sendPanel("DISP_OFF", "Push");
    assert.equal(h.fireTimerUnchecked(oldPwr).feedback.length, 0, "b5: stale pendingPower fired");
    assert.equal(h.getState().pendingPower["1"]?.expected, "standby");

    h.sendPanel("SRC2", "Push");
    const oldSrcH = h.getState().srcHolds["2"].timer;
    h.sendPanel("SRC2", "Release");
    h.sendPanel("SRC2", "Push");
    assert.equal(h.fireTimerUnchecked(oldSrcH).clear.length, 0, "b5: stale srcHold cleared");

    h.sendPanel("Z2", "Push");
    const oldZH = h.getState().zoneHolds["2"].timer;
    h.sendPanel("Z2", "Release");
    h.sendPanel("Z2", "Push");
    assert.equal(h.fireTimerUnchecked(oldZH).feedback.length, 0, "b5: stale zoneHold fired");
    checkIdleAfterFinalize(h, "b5-finalize");
    checks += 4;
  }

  // 6. Zone/display removal, page shrink clamping, empty system, foreign prefix, out-of-range slots
  {
    const h = createHarness(fnNode, { ZONE_SLOTS: 2, DISP_SLOTS: 2, SRC_SLOTS: 2 }, zonesWorld());
    h.sendRefresh();
    h.sendPanel("Z_NEXT", "Push");
    assert.equal(h.getState().zonePage, 1);
    h.sendPanel("D_NEXT", "Push");
    assert.equal(h.getState().dispPage, 1);
    h.sendPanel("SRC_NEXT", "Push");
    assert.equal(h.getState().srcPage, 1);
    h.setNhd({ online: true, endpoints: { inputs: { "1": "IN1-A" }, outputs: {} }, groups: {}, routes: { video: {} } });
    checkOutputs(h.sendRefresh(), h, null, "b6-shrink");
    assert.equal(h.getState().zonePage, 0);
    assert.equal(h.getState().dispPage, 0);
    assert.equal(h.getState().srcPage, 0);
    assert.equal(h.sendPanel("DISP_ON", "Push").dispOn.length, 0, "b6: powered empty zone");
    assert.equal(h.sendPanel("Z9", "Push").feedback.length, 1, "b6: out-of-range slot acts as refresh");
    assert.equal(h.sendPanel("Z1", "Push", "OTHER").feedback.length, 1, "b6: foreign prefix acts as refresh");
    assert.equal(h.sendPanel("BACK", "Release").feedback.length, 0);
    checkStateInvariants(h, "b6-end");
    checks += 4;
  }

  // 7. Zone hold cancels on zone page change or zone removal before HOLD_MS
  {
    const h = createHarness(fnNode, { ZONE_SLOTS: 2, HOLD_MS: 800 }, zonesWorld());
    h.sendRefresh();
    h.sendPanel("Z2", "Push");
    h.sendPanel("Z_NEXT", "Push");
    assert.equal(h.tick(800).feedback.length, 0, "b7: zone hold fired after zone page change");
    h.sendPanel("Z_PREV", "Push");
    h.sendPanel("Z2", "Push");
    h.setNhd({ ...zonesWorld(), groups: {} });
    h.sendRefresh("nhd.groups");
    assert.equal(Object.keys(h.getState().zoneHolds).length, 0, "b7: refresh after zone removal left zoneHold active");
    assert.equal(h.tick(800).feedback.length, 0, "b7: zone hold fired after zone removal");
    assert.equal(h.activeTimers().length, 0);
    // Reordered zone at Z2 (Alpha inserted before Lobby) must cancel zoneHold for Lobby
    h.setNhd({ ...zonesWorld(), groups: { Lobby: ["out1", "out2"] } });
    h.sendRefresh("nhd.groups");
    h.sendPanel("Z2", "Push");
    h.setNhd({ ...zonesWorld(), groups: { Alpha: ["out1"], Lobby: ["out1", "out2"] } });
    h.sendRefresh("nhd.groups");
    assert.equal(Object.keys(h.getState().zoneHolds).length, 0, "b7: zone reorder at held slot left zoneHold active");
    assert.equal(h.tick(800).feedback.length, 0, "b7: reordered zone hold still opened Lobby");
    checks += 2;
  }

  // 8. Zone switch via tap cancels pending srcHolds
  {
    const h = createHarness(fnNode, { HOLD_MS: 800 }, zonesWorld({ out1: "in1", out2: "in1" }));
    h.sendRefresh();
    h.sendPanel("SRC1", "Push");
    h.sendPanel("Z2", "Push");
    h.sendPanel("Z2", "Release");
    assert.equal(h.tick(800).clear.length, 0, "b8: srcHold fired after zone tap");
    assert.equal(h.activeTimers().length, 0);
    checks += 1;
  }

  // 9. Silent zone/group change without refresh before zone hold or source hold expires
  {
    const h = createHarness(fnNode, { HOLD_MS: 800 }, zonesWorld({ out1: "in1", out2: "in1" }));
    h.sendRefresh();
    h.sendPanel("Z2", "Push");
    h.setNhd({ ...zonesWorld(), groups: {} });
    assert.equal(h.tick(800).feedback.length, 0, "b9: zone hold opened deleted zone without refresh");

    const h2 = createHarness(fnNode, { HOLD_MS: 800 }, zonesWorld({ out1: "in1", out2: "null" }));
    h2.sendRefresh();
    h2.sendPanel("SRC1", "Push");
    h2.setNhd(zonesWorld({ out1: "null", out2: "null" }));
    assert.equal(h2.tick(800).clear.length, 0, "b9: source hold cleared after silent unroute");

    // Silent zone fallback (Lobby removed while holding SRC1 -> falls back to All Displays) must cancel srcHold
    const h3 = createHarness(fnNode, { HOLD_MS: 800 }, zonesWorld({ out1: "in1", out2: "in1" }));
    h3.sendRefresh();
    h3.sendPanel("Z2", "Push");
    h3.sendPanel("Z2", "Release");
    h3.sendPanel("SRC1", "Push");
    h3.setNhd({ ...zonesWorld({ out1: "in1", out2: "in1" }), groups: {} });
    assert.equal(h3.tick(800).clear.length, 0, "b9: source hold cleared All Displays after Lobby disappeared");
    assert.equal(h3.activeTimers().length, 0);
    checks += 2;
  }

  // 10. Unknown wall membership (before first vw get) suppresses zones, routing, clearing, and power
  {
    const preVw = {
      online: true,
      endpoints: { inputs: { "1": "IN1-A" }, outputs: { "1": "OUT1", "2": "OUT2" } },
      groups: { Lobby: ["out1", "out2"] },
      routes: { video: { out1: "in1", out2: "in1" } },
      displayPower: { out1: "on", out2: "on" },
    };
    const h = createHarness(fnNode, { HOLD_MS: 800 }, preVw);
    checkOutputs(h.sendRefresh(), h, null, "b10-pre-vw");
    h.sendPanel("SRC1", "Push");
    assert.equal(h.sendPanel("SRC1", "Release").route.length, 0, "b10: routed before vw get");
    h.sendPanel("SRC1", "Push");
    assert.equal(h.tick(800).clear.length, 0, "b10: cleared before vw get");
    h.sendPanel("Z1", "Push");
    assert.equal(h.tick(800).feedback.length, 0, "b10: opened P9 before vw get");
    assert.equal(h.sendPanel("DISP_ON", "Push").dispOn.length, 0, "b10: powered before vw get");
    assert.equal(h.sendPanel("ZONE_OFF", "Push").dispOff.length, 0, "b10: zone powered before vw get");
    assert.equal(h.activeTimers().length, 0, "b10: started hold/pending timer before vw get");
    // Partial wall entry (scene get arrived, outputs missing on WallB) still waits
    h.setNhd({
      ...preVw,
      videowalls: {
        WallA: { outputs: { "2": true } },
        WallB: { scenes: ["S1"] },
      },
    });
    checkOutputs(h.sendRefresh(), h, null, "b10-partial-walls");
    h.sendPanel("SRC1", "Push");
    assert.equal(h.sendPanel("SRC1", "Release").route.length, 0, "b10: routed with partial wall membership");
    // Once vw get completes with videowallOutputs, only OUT1 is routed
    h.setNhd({ ...preVw, videowallOutputs: { "2": true } });
    checkOutputs(h.sendRefresh("nhd.videowallOutputs"), h, null, "b10-post-vw");
    h.sendPanel("SRC1", "Push");
    const routed = h.sendPanel("SRC1", "Release");
    assert.equal(routed.route.length, 1);
    assert.equal(routed.route[0].output, 1, "b10: routed excluded wall decoder after vw get");
    checks += 3;
  }

  // 11. Unknown raw source alias displays verbatim on P9 and does not confirm pending clear
  {
    const rawWorld = {
      online: true,
      endpoints: { inputs: { "1": "IN1-Media" }, outputs: { "1": "OUT1-Lobby" } },
      groups: { Lobby: ["out1"] },
      videowallOutputs: {},
      routes: { video: { out1: "GuestLaptop" } },
    };
    const h = createHarness(fnNode, { HOLD_MS: 800, EXPECT_TIMEOUT_MS: 8000 }, rawWorld);
    const init = h.sendRefresh();
    const d2 = init.feedback[0].find((f) => f.path === "NHD_Z_D2");
    assert.equal(d2.payload.text2, "GuestLaptop", "b11: P9 hid raw unknown alias as Unrouted");

    h.sendPanel("SRC1", "Push");
    h.sendPanel("SRC1", "Release");
    h.sendPanel("SRC1", "Push");
    const clr = h.tick(800);
    assert.equal(clr.clear.length, 1, "b11: hold did not emit clear");
    assert.ok(h.getState().pendingRoutes["1"] && h.getState().pendingRoutes["1"].expected === null);

    // Raw alias refresh must NOT confirm pending clear
    h.sendRefresh("nhd.routes");
    assert.ok(h.getState().pendingRoutes["1"], "b11: raw alias falsely confirmed pending clear");
    assert.equal(h.activeTimers().length, 1, "b11: clear timer lost on raw alias refresh");

    // Timeout reverts display back to raw alias "GuestLaptop"
    const rev = h.tick(8000);
    assert.equal(rev.feedback[0].find((f) => f.path === "NHD_Z_D2").payload.text2, "GuestLaptop", "b11: timeout lost raw alias");
    assert.equal(h.activeTimers().length, 0);
    checks += 2;
  }

  return checks;
}

function verify(fnNode, quick = false) {
  const s1 = runSuiteSourceInterleavings(fnNode, quick ? 3 : 4);
  const s2 = runSuiteZoneAndPowerInterleavings(fnNode, quick ? 3 : 4);
  const s3 = runSuiteBoundariesAndEdges(fnNode);
  return {
    transitions: s1.transitions + s2.transitions + s3,
    states: s1.statesVisited + s2.statesVisited,
    suites: { src: s1, zone: s2, boundaries: s3 },
  };
}

const t0 = Date.now();
const res = verify(source, false);
const elapsedMs = Date.now() - t0;
console.log(
  `PASS: Checked ${res.transitions} transitions across ${res.states} states ` +
  `(src: ${res.suites.src.transitions}/${res.suites.src.statesVisited}, ` +
  `zone: ${res.suites.zone.transitions}/${res.suites.zone.statesVisited}, ` +
  `boundaries: ${res.suites.boundaries}) on ${path.relative(repoRoot, componentPath)} in ${elapsedMs} ms`,
);

if (selfTest) {
  const breaks = [
    // I1: pending lifecycle
    ["const matches = entry.expected === null\n            ? (actual.num === null && actual.alias === null)\n            : (actual.num === entry.expected);",
     "const matches = actual.num === entry.expected;"],
    ["return { num: null, alias: raw };", "return { num: null, alias: null };"],
    ["if (matches) {\n            if (entry.timer) clearTimeout(entry.timer);\n            delete state.pendingRoutes[key];\n        }",
     "if (false) {}"],
    ["if (displayPower[\"out\" + key] === entry.expected) {\n            if (entry.timer) clearTimeout(entry.timer);\n            delete state.pendingPower[key];\n        }",
     "if (false) {}"],
    ["if (state.pendingRoutes[key] && state.pendingRoutes[key].timer) {\n        clearTimeout(state.pendingRoutes[key].timer);\n    }", ""],
    ["if (state.pendingPower[key] && state.pendingPower[key].timer) {\n        clearTimeout(state.pendingPower[key].timer);\n    }", ""],
    ["if (state.pendingRoutes[key] !== entry) return;", "if (false) return;"],
    ["if (state.pendingPower[key] !== entry) return;", "if (false) return;"],
    ["delete state.pendingRoutes[key];\n        emitFeedback(null, null);", "emitFeedback(null, null);"],
    ["delete state.pendingPower[key];\n        emitFeedback(null, null);", "emitFeedback(null, null);"],

    // I2: source & zone hold exclusivity
    ["if (!entry.litAtPush || !liveView.wallsKnown || liveView.online === false) return;", "if (!liveView.wallsKnown || liveView.online === false) return;"],
    ["entry.fired = true;\n            if (!entry.litAtPush || !liveView.wallsKnown || liveView.online === false) return;", "if (!entry.litAtPush || !liveView.wallsKnown || liveView.online === false) return;"],
    ["reconcileHolds(view);", ""],
    ["if (state.srcHolds[srcSlot] !== entry) return;\n            entry.timer = null;\n            const liveView = computeView();\n            if (state.srcHolds[srcSlot] !== entry) return;", "entry.timer = null; const liveView = computeView();"],
    ["if (state.zoneHolds[zoneSlot] !== entry) return;\n            entry.timer = null;\n            const liveView = computeView();\n            if (state.zoneHolds[zoneSlot] !== entry) return;", "entry.timer = null; const liveView = computeView();"],
    // Note: zone/disp/src/back clearHoldMap() calls before emitFeedback() are backed by reconcileHolds(view) in computeView().
    ["if (!entry || !view.wallsKnown || entry.zonePage !== state.zonePage) return false;\n    const zone = view.zones[state.zonePage * zoneSlots + (Number(slot) - 1)];\n    return Boolean(zone && zone.key === entry.zoneKey);", "return true;"],
    ["if (!entry || !view.wallsKnown || entry.srcPage !== state.srcPage || entry.zoneKey !== view.activeZone.key || entry.page !== state.page || entry.selectedDisplay !== state.selectedDisplay) {", "if (!entry) {"],

    // I3: feedback completeness & lit copy
    ["text2 = total > 1 ? (\"on \" + matching + \" of \" + total + \" · hold: clear\") : \"hold: clear\";", "text2 = \"IN\" + inNum;"],
    ["text2 = total > 1 ? (\"on \" + matching + \" of \" + total + \" · hold: clear\") : \"hold: clear\";", "text2 = \"hold: clear\";"],
    ["const empty = () => ({ status: 3, text1: \"\", text2: \"\", value: \"\" });", "const empty = () => ({ status: 0, text1: \"\", text2: \"\", value: \"\" });"],
    ["{ status: page > 0 ? 1 : 2, text1: \"\", text2, value: \"\" }", "{ status: page > 0 ? 1 : 2, text1: \"PREV\", text2, value: \"\" }"],
    ["status: isLit ? 2 : 1,", "status: matching > 0 ? 2 : 1,"],

    // I4: grounded paging & output shape
    ["return Math.max(0, Math.min(page, pages - 1));", "return Math.max(0, Math.min(page, pages));"],
    ["function outArg(nums) {\n    return nums.length === 1 ? nums[0] : nums.slice();\n}", "function outArg(nums) {\n    return nums.slice();\n}"],

    // I5: finalize hygiene
    ["if (entry && entry.timer) clearTimeout(entry.timer);\n        }\n        state[group] = {};", "}\n        state[group] = {};", "finalize"],

    // I6: wall & manual exclusion and known wall membership gate
    ["if (isPlainObject(nhd.videowallOutputs)) return true;", "return true;"],
    ["const allOutKeys = wallsKnown ? sortedNumericKeys(outputs).filter(n => !excluded.has(n)) : [];", "const allOutKeys = sortedNumericKeys(outputs).filter(n => !excluded.has(n));"],
    ["if (wallsKnown) {\n        const groupNames = Object.keys(groups).sort();", "if (true) {\n        const groupNames = Object.keys(groups).sort();"],
    ["return walls.length > 0 && walls.every(w =>", "return walls.length > 0 && walls.some(w =>"],
    // Note: handler-level !view.wallsKnown checks are backed by empty allOutKeys/zones when !wallsKnown.
    ["if (!entry.fired && view.wallsKnown && view.inKeys.includes(entry.inNum) && view.targetOutputs.length > 0)", "if (view.wallsKnown && view.inKeys.includes(entry.inNum) && view.targetOutputs.length > 0)"],
    ["for (const n of sortedNumericKeys(wall.outputs)) excluded.add(n);", ""],
    ["for (const n of sortedNumericKeys(lscreenOutputs[key])) excluded.add(n);", ""],
    ["for (const n of sortedNumericKeys(nhd.videowallOutputs)) excluded.add(n);", ""],
    ["const excluded = new Set(manualExcluded);", "const excluded = new Set();"],

    // I7: Display vs Zone power & Back reset
    ["const nums = isZoneScope ? view.activeZone.outNums : view.targetOutputs;", "const nums = view.targetOutputs;"],
    ["state.page = \"zones\";\n    state.selectedDisplay = null;", "state.page = \"zones\";"],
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
