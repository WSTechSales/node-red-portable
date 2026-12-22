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
  const activeZone = zones.find((z) => z.key === state.selectedZone) || { outNums: [] };
  const dispItems = [{ kind: "whole", outNum: null, label: "Whole zone" }];
  for (const num of activeZone.outNums) {
    dispItems.push({ kind: "display", outNum: num });
  }
  return { inputs, outputs, videoRoutes, displayPower, online, wallsKnown, excluded, inKeys, zones, activeZone, dispItems };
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

  const start = s.srcPage * cfg.SRC_SLOTS;
  const visible = v.inKeys.slice(start, start + cfg.SRC_SLOTS);
  const ready = v.online !== false && v.wallsKnown;
  const selected = ready && visible.includes(s.source?.num) ? s.source.num : null;
  function card(name, text1, text2, lit) {
    const p = byPath.get(pfx + name);
    assert.ok(p, label + ": missing " + name);
    if (text1 === undefined) {
      assert.deepEqual({ ...p }, { status: 3, text1: "", text2: "", value: "" }, label + ": empty " + name);
      return;
    }
    assert.equal(p.text1, text1, label + ": name " + name);
    assert.equal(p.text2, v.online === false ? "Offline" : text2, label + ": detail " + name);
    assert.equal(p.status, lit ? 2 : 1, label + ": highlight " + name);
  }
  function output(name, text, nums, single) {
    const ids = nums.map(n => effRoute(v.videoRoutes, s, v.online, n));
    const matches = ids.filter(id => id !== null && id === selected).length;
    const count = selected === null ? ids.filter(Boolean).length : matches;
    const source = new Set(ids).size > 1 ? "Mixed" : ids[0] ? v.inputs[ids[0]].replace(/^IN[0-9]+-/, "") : "Unrouted";
    const detail = single ? source : source + " · on " + count + " of " + nums.length;
    card(name, text, !v.wallsKnown ? "Loading..." : nums.length ? detail : "Unavailable", matches > 0);
  }
  for (let i = 0; i < cfg.SRC_SLOTS; i++) {
    const n = visible[i];
    card("SRC" + (i + 1), v.inputs[n]?.replace(/^IN[0-9]+-/, ""), "IN" + n, n === selected);
  }
  for (let i = 0; i < cfg.ZONE_SLOTS; i++) {
    const z = v.zones[s.zonePage * cfg.ZONE_SLOTS + i];
    output("Z" + (i + 1), z?.label, z?.outNums || [], false);
  }
  for (let i = 0; i < cfg.DISP_SLOTS; i++) {
    const d = v.dispItems[s.dispPage * cfg.DISP_SLOTS + i];
    const n = d?.outNum;
    output("D" + (i + 1), n ? v.outputs[n].replace(/^OUT[0-9]+-/, "") : d?.label, n ? [n] : v.activeZone.outNums, !!n);
  }
  for (const name of ["DISP_ON", "DISP_OFF", "ZONE_ON", "ZONE_OFF"]) {
    const p = byPath.get(pfx + name);
    const want = name.endsWith("_ON") ? "on" : "standby";
    const nums = name.startsWith("DISP") && s.powerDisplay !== null
      ? v.dispItems.slice(s.dispPage * cfg.DISP_SLOTS, (s.dispPage + 1) * cfg.DISP_SLOTS)
          .filter(d => d.outNum === s.powerDisplay).map(d => d.outNum)
      : v.activeZone.outNums;
    const lit = ready && nums.length && nums.every(n => (s.pendingPower[n]?.expected ?? v.displayPower["out" + n]) === want);
    assert.equal(p.status, lit ? 2 : 1, label + ": power " + name);
    if (!ready) assert.equal(p.text2, v.online === false ? "Offline" : "Loading...");
  }
  assert.equal(byPath.size, 10 + cfg.ZONE_SLOTS + cfg.DISP_SLOTS + cfg.SRC_SLOTS, `${label}: wrong feedback count`);
}

function checkStateInvariants(h, label) {
  // I8: single context key, zero global writes
  assert.deepEqual(h.getStoreKeys(), ["state"], `${label}: I8 violated — context keys ${JSON.stringify(h.getStoreKeys())}`);
  assert.equal(h.getGlobalWrites(), 0, `${label}: I8 violated — global write`);

  const s = h.getState();
  const active = h.activeTimers();
  const ids = [];
  for (const group of ["holds", "pendingRoutes", "pendingPower"]) {
    for (const entry of Object.values(s[group])) {
      const t = active.find(t => t.id === entry.timer);
      assert.ok(t, label + ": missing live timer " + group);
      assert.equal(t.delay, group === "holds" ? h.cfg.HOLD_MS : h.cfg.EXPECT_TIMEOUT_MS);
      ids.push(t.id);
    }
  }
  assert.deepEqual(ids.sort(), active.map(t => t.id).sort(), label + ": orphan or duplicate timer");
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
  for (const group of ["holds", "pendingRoutes", "pendingPower"]) {
    assert.equal(Object.keys(s[group] || {}).length, 0, `${label}: I5 violated — finalize left ${group}`);
  }
}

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

function openDisplays(h, key = "Z2") {
  h.sendPanel(key);
  const out = h.tick(800);
  assert.equal(out.feedback.length, 1);
  assert.equal(out.feedback[0].find(f => f.path === h.cfg.PATH_PREFIX + "_" + key).payload.page, h.cfg.DISPLAYS_PAGE);
  assert.equal(h.getState().source, null);
  assert.equal(h.sendPanel(key, "Release").route.length, 0);
}

function tap(h, key) {
  h.sendPanel(key);
  return h.sendPanel(key, "Release");
}

function interleavings(fnNode, displays, depth) {
  const visited = new Set();
  let transitions = 0;
  const targets = displays ? { D1: [1, 2], D2: [1], D3: [2] } : { Z2: [1, 2], Z3: [2] };
  const events = ["SRC1", "SRC2", "SRC_NEXT", "refresh", "BACK",
    ...Object.keys(targets).flatMap(k => [k, "-" + k])];
  if (displays) events.push("DISP_ON", "ZONE_OFF");

  function step(h, event, label) {
    const before = clone(h.getState());
    const selected = before.srcPage === 0 ? before.source?.num ?? null : before.source?.num === 3 ? 3 : null;
    const expected = { route: [], clear: [], dispOn: [], dispOff: [] };
    let nav = null;
    let source = before.source?.num ?? null;
    let focus = before.powerDisplay;
    let page = before.page;
    const active = page === (displays ? "displays" : "zones");
    let out;
    if (event === "refresh") {
      const world = zonesWorld({ out1: "in2", out2: "in1" }, { out1: "standby", out2: "on" });
      h.setNhd(world);
      out = h.sendRefresh();
      for (const [group, actual] of [["pendingRoutes", world.routes.video], ["pendingPower", world.displayPower]]) {
        for (const [n, { expected }] of Object.entries(before[group])) {
          const value = actual["out" + n];
          const matches = (group === "pendingRoutes" ? parseRouteInput(value) : value) === expected;
          assert.equal(h.getState()[group][n]?.expected, matches ? undefined : expected, label);
        }
      }
    } else if (typeof event === "number") {
      out = h.fireTimer(event);
      for (const group of ["pendingRoutes", "pendingPower"]) {
        for (const [n, entry] of Object.entries(before[group])) {
          if (entry.timer === event) assert.equal(h.getState()[group][n], undefined, label);
        }
      }
      for (const [key, entry] of Object.entries(before.holds)) {
        if (entry.timer !== event) continue;
        assert.ok(active && targets[key], label);
        if (displays) {
          expected.clear.push(targets[key]);
          focus = key === "D1" ? null : targets[key][0];
        } else {
          nav = { path: "NHD_Z_" + key, page: "P9" };
          page = "displays";
          source = null;
          assert.equal(h.getState().selectedZone, key === "Z2" ? "group:Lobby" : "group:Patio");
        }
      }
    } else if (event.startsWith("-")) {
      const key = event.slice(1);
      out = h.sendPanel(key, "Release");
      if (before.holds[key] && selected !== null) {
        assert.ok(active, label);
        expected.route.push(targets[key]);
        assert.equal(out.route[0]?.input, selected, label);
        if (displays) focus = key === "D1" ? null : targets[key][0];
      }
    } else {
      out = h.sendPanel(event);
      if (event === "BACK") {
        page = "zones";
        source = focus = null;
      }
      if (event === "SRC1") source = before.srcPage ? 3 : 1;
      if (event === "SRC2" && !before.srcPage) source = 2;
      if (active && targets[event]) assert.ok(h.getState().holds[event], label);
      if (page === "displays" && event === "DISP_ON") expected.dispOn.push(focus ? [focus] : [1, 2]);
      if (page === "displays" && event === "ZONE_OFF") expected.dispOff.push([1, 2]);
    }
    const after = h.getState();
    assert.equal(after.source?.num ?? null, source, label);
    assert.equal(after.page, page, label);
    assert.equal(after.powerDisplay, focus, label);
    if (before.page !== page || event === "BACK" || before.srcPage !== after.srcPage || source !== (before.source?.num ?? null)) {
      assert.deepEqual(Object.keys(after.holds), [], label);
    }
    for (const [port, outputs] of Object.entries(expected)) {
      assert.deepEqual(out[port].map(msg => normalizeOutNums(msg.output)), outputs, label + ": " + port);
      for (const n of outputs.flat()) {
        const route = port === "route" || port === "clear";
        const value = route ? (port === "route" ? selected : null) : (port === "dispOn" ? "on" : "standby");
        assert.equal((route ? after.pendingRoutes : after.pendingPower)[n]?.expected, value, label);
      }
    }
    if (nav || Object.values(expected).some(a => a.length)) assert.equal(out.feedback.length, 1, label);
    checkOutputs(out, h, nav, label);
    checkStateInvariants(h, label);
  }

  function visit(trace) {
    const h = createHarness(fnNode, { SRC_SLOTS: 2 }, zonesWorld());
    h.sendRefresh();
    if (displays) openDisplays(h);
    h.sendPanel("SRC1");
    for (const event of trace) step(h, event, (displays ? "P9 " : "P3 ") + trace.join(" "));
    const key = JSON.stringify([trace.length, h.getState(), h.getNhd()], (k, v) => k === "timer" ? true : v);
    if (visited.has(key)) return;
    visited.add(key);
    if (trace.length < depth) {
      for (const event of [...events, ...h.activeTimers().map(t => t.id)]) {
        transitions++;
        visit([...trace, event]);
      }
    }
    checkIdleAfterFinalize(h, "finalize");
  }
  visit([]);
  return { transitions, statesVisited: visited.size };
}

function runSuiteBoundariesAndEdges(fnNode) {
  let checks = 0;
  {
    const h = createHarness(fnNode, {}, zonesWorld());
    h.sendPanel("SRC1");
    assert.equal(h.getState().source, null);
    assert.equal(tap(h, "Z1").route.length, 0);
    h.sendPanel("SRC2");
    h.sendPanel("Z2");
    h.sendPanel("Z3");
    const opened = h.tick(800);
    assert.equal(opened.feedback.length, 1);
    checkOutputs(opened, h, { path: "NHD_Z_Z2", page: "P9" }, "two held zones");
    assert.equal(h.sendPanel("Z3", "Release").route.length, 0);
    checkIdleAfterFinalize(h, "two held zones");
    checks += 3;
  }
  const create = (cfg = {}) => {
    const h = createHarness(fnNode, cfg, zonesWorld());
    h.sendRefresh();
    return h;
  };
  for (const key of ["Z2", "D1", "D2"]) {
    const h = create();
    if (key.startsWith("D")) openDisplays(h);
    assert.equal(tap(h, key).route.length, 0);
    h.sendPanel("SRC2");
    assert.equal(h.tick(800).clear.length, 0);
    assert.equal(h.sendPanel("SRC2", "Release").route.length, 0);
    h.sendPanel(key);
    assert.equal(h.tick(799).feedback.length, 0);
    const tapOut = h.sendPanel(key, "Release");
    assert.equal(tapOut.route.length, 1);
    assert.equal(tapOut.route[0].input, 2);
    assert.equal(h.tick(7999).feedback.length, 0);
    const timeout = h.tick(1);
    assert.equal(timeout.feedback.length, key === "D2" ? 1 : 2);
    assert.equal(h.activeTimers().length, 0);
    checkFeedback(timeout.feedback.at(-1), h, null, "timeout");
    h.sendPanel(key);
    assert.equal(h.tick(799).feedback.length, 0);
    const held = h.tick(1);
    const zone = key === "Z2";
    checkOutputs(held, h, zone ? { path: "NHD_Z_Z2", page: "P9" } : null, key);
    assert.equal(held.feedback.length, 1);
    assert.equal(held.clear.length, zone ? 0 : 1);
    assert.equal(h.sendPanel(key, "Release").route.length, 0);
    checkIdleAfterFinalize(h, key);
    checks += 3;
  }

  {
    const h = create();
    openDisplays(h);
    h.sendPanel("SRC2");
    tap(h, "D2");
    assert.deepEqual(normalizeOutNums(h.sendPanel("ZONE_OFF").dispOff[0]?.output), [1, 2]);
    assert.equal(h.sendPanel("DISP_ON").dispOn[0]?.output, 1);
    h.sendPanel("D2");
    h.getNhd().routes.video.out1 = "in3";
    assert.equal(h.tick(800).clear.length, 0, "pending route masked silent switch");
    h.sendRefresh();
    assert.equal(h.getState().pendingRoutes[1]?.expected, 2);
    h.setNhd(zonesWorld({ out1: "in2" }));
    h.sendRefresh();
    assert.equal(h.activeTimers().length, 0, "confirmed route or power still pending");
    checks += 5;
  }

  {
    const h = create();
    openDisplays(h);
    h.sendPanel("SRC2");
    tap(h, "D2");
    h.sendPanel("D2");
    h.getNhd().routes.video.out1 = "in2";
    h.sendRefresh();
    assert.equal(h.tick(800).clear[0]?.output, 1, "normal confirmation interrupted hold");
    checks++;
  }

  // Wall decoder exclusion (outputs, lscreenOutputs, videowallOutputs, EXCLUDE_OUTPUTS) and __all__ collision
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

  {
    const h = create();
    openDisplays(h);
    h.sendPanel("SRC1");
    tap(h, "D2");
    h.sendPanel("DISP_ON");
    const old = h.activeTimers();
    h.sendPanel("SRC2");
    tap(h, "D2");
    h.sendPanel("DISP_OFF");
    for (const t of old) assert.equal(h.fireTimerUnchecked(t.id).feedback.length, 0);
    checkStateInvariants(h, "superseded");
    assert.equal(h.tick(7999).feedback.length, 0);
    const out = h.tick(1);
    assert.equal(out.feedback.length, 2);
    checkFeedback(out.feedback.at(-1), h, null, "power timeout");
    checkStateInvariants(h, "after timeouts");
    assert.equal(h.activeTimers().length, 0);
    checks += 4;
  }
  for (const key of ["Z1", "D2"]) {
    const h = create();
    if (key === "D2") openDisplays(h);
    h.sendPanel(key);
    const old = h.activeTimers()[0];
    h.sendPanel(key);
    assert.equal(h.fireTimerUnchecked(old.id).feedback.length, 0);
    checkStateInvariants(h, "duplicate push");
    checkIdleAfterFinalize(h, "hold cancel");
    checks++;
  }
  // Zone/display removal, page shrink clamping, empty system, foreign prefix, out-of-range slots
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

  // Zone hold cancels on zone page change or zone removal before HOLD_MS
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
    assert.equal(Object.keys(h.getState().holds).length, 0, "b7: refresh after zone removal left zoneHold active");
    assert.equal(h.tick(800).feedback.length, 0, "b7: zone hold fired after zone removal");
    assert.equal(h.activeTimers().length, 0);
    // Reordered zone at Z2 (Alpha inserted before Lobby) must cancel zoneHold for Lobby
    h.setNhd({ ...zonesWorld(), groups: { Lobby: ["out1", "out2"] } });
    h.sendRefresh("nhd.groups");
    h.sendPanel("Z2", "Push");
    h.setNhd({ ...zonesWorld(), groups: { Alpha: ["out1"], Lobby: ["out1", "out2"] } });
    h.sendRefresh("nhd.groups");
    assert.equal(Object.keys(h.getState().holds).length, 0, "b7: zone reorder at held slot left zoneHold active");
    assert.equal(h.tick(800).feedback.length, 0, "b7: reordered zone hold still opened Lobby");
    checks += 2;
  }

  {
    const h = create();
    h.sendPanel("SRC1");
    h.getNhd().endpoints.inputs[1] = "IN1-New";
    h.sendRefresh();
    assert.equal(tap(h, "Z1").route.length, 0, "selection followed a replaced alias");
    checkOutputs(h.sendRefresh(), h, null, "new input");
    checks++;
  }
  for (const [key, change] of [
    ["SRC1", w => { delete w.endpoints.inputs[1]; }],
    ["SRC1", w => { w.endpoints.inputs[1] = "IN1-Replaced"; }],
    ["Z2", w => { w.groups.Alpha = ["out1"]; }],
    ["Z2", w => { w.groups.Lobby = ["out1"]; }],
    ["Z2", w => { w.endpoints.outputs[2] = "OUT2-New"; }],
    ["D1", w => { delete w.groups.Lobby; }],
    ["D1", w => { w.videowallOutputs = { 2: true }; }],
    ["D2", w => { w.groups.Lobby.reverse(); }],
    ["D2", w => { w.routes.video.out1 = "in2"; }],
    ["D2", w => { w.online = false; }],
    ["ZONE_OFF", w => { w.groups.Lobby = ["out1"]; }],
    ["DISP_ON", w => { delete w.groups.Lobby; }],
  ]) {
    for (const phase of ["push", "release", "hold", "refresh"]) {
      const output = /^[ZD][0-9]/.test(key);
      if (phase !== "push" && !output) continue;
      const h = create();
      if (!key.startsWith("SRC") && !/^Z[0-9]/.test(key)) openDisplays(h);
      h.sendPanel("SRC2");
      if (phase !== "push") h.sendPanel(key);
      change(h.getNhd());
      const out = phase === "push" ? h.sendPanel(key) : phase === "refresh" ? h.sendRefresh() : null;
      if (out) {
        assert.equal(out.dispOn.length + out.dispOff.length + out.route.length + out.clear.length, 0);
        assert.equal(out.feedback.length, 1, key + " must redraw");
      }
      if (phase === "release") assert.equal(h.sendPanel(key, "Release").route.length, 0);
      const expiry = h.tick(800);
      assert.equal(expiry.clear.length, 0, key + " stale clear " + phase);
      assert.ok(!expiry.feedback.flat().some(f => f.payload.page));
      assert.equal(h.sendPanel(key, "Release").route.length, 0);
      assert.equal(h.activeTimers().length, 0);
      assert.notEqual(h.getState().source?.num, 1);
      checks++;
    }
  }
  {
    const h = create({ DISP_SLOTS: 2, SRC_SLOTS: 2 });
    openDisplays(h);
    h.sendPanel("SRC1");
    h.sendPanel("D2");
    h.sendPanel("D_NEXT");
    assert.equal(h.tick(800).clear.length, 0);
    h.sendPanel("SRC_NEXT");
    assert.equal(tap(h, "D1").route.length, 0);
    h.sendPanel("SRC_PREV");
    assert.equal(tap(h, "D1").route[0]?.output, 2);
    h.sendPanel("D_PREV");
    assert.equal(h.sendPanel("DISP_OFF").dispOff.length, 0);
    checks += 3;
  }
  {
    const h = create();
    openDisplays(h);
    h.sendPanel("SRC1");
    h.sendPanel("D1");
    tap(h, "D2");
    assert.equal(h.tick(800).clear.length, 0, "whole-zone hold survived overlapping route");
    h.sendPanel("D2");
    h.sendPanel("BACK");
    assert.equal(h.tick(800).clear.length, 0);
    assert.equal(tap(h, "Z2").route.length, 0);
    checks += 3;
  }
  // Unknown wall membership (before first vw get) suppresses zones, routing, clearing, and power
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
    const routed = tap(h, "Z1");
    assert.equal(routed.route.length, 1);
    assert.equal(routed.route[0].output, 1, "b10: routed excluded wall decoder after vw get");
    checks += 3;
  }

  // Unknown raw source alias displays verbatim on P9 and does not confirm pending clear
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

    openDisplays(h);
    h.sendPanel("D2");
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

  const boundaries = runSuiteBoundariesAndEdges(fnNode);
  const p3 = interleavings(fnNode, false, quick ? 2 : 4);
  const p9 = interleavings(fnNode, true, quick ? 2 : 4);
  return { p3, p9, boundaries };
}

console.log("PASS: nhd-zones-ui", verify(source));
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

    // I2 and I9: output gestures and the last draw
    ["if (state.holds[key] !== entry) return;", "if (!state.holds[key]) return;"],
    ["if (!held && view.selected === null) return;", ""],
    ["if (held && state.page === \"zones\")", "if (false)"],
    ["input: view.selected", "input: 99"],
    ["state.source = action.source;", "state.source = null;"],
    ["state.source = null;\n    state.page = page;", "state.page = page;"],
    ["if (action?.id !== state.shown[key]) {", "if (false) {"],
    ["action?.id !== entry.id || ", ""],
    ["const id = [zone, members];", "const id = [zone];"],
    ['if (state.source && inputs[state.source.num] !== state.source.alias) state.source = null;', ''],
    ["unexpected ? actual : null", "null"],
    ["raw !== pending.previous &&", ""],
    ["sources.includes(state.source.num)", "true"],
    ["if (view.actions[key]?.id !== state.holds[key].id) cancelHold(key);", ""],
    ["if (view.actions[other].nums.some(n => action.nums.includes(n))) cancelHold(other);", ""],
    // I3: feedback
    ["matches > 0", "matches > 1"],
    ["count + \" of \" + routes.length", "count"],
    ["view.selected === num ? 2 : 1", "1"],
    ["const empty = () => ({ status: 3, text1: \"\", text2: \"\", value: \"\" });", "const empty = () => ({ status: 0, text1: \"\", text2: \"\", value: \"\" });"],
    ["{ status: page > 0 ? 1 : 2, text1: \"\", text2, value: \"\" }", "{ status: page > 0 ? 1 : 2, text1: \"PREV\", text2, value: \"\" }"],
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
    ["for (const n of sortedNumericKeys(wall.outputs)) excluded.add(n);", ""],
    ["for (const n of sortedNumericKeys(lscreenOutputs[key])) excluded.add(n);", ""],
    ["for (const n of sortedNumericKeys(nhd.videowallOutputs)) excluded.add(n);", ""],
    ["const excluded = new Set(manualExcluded);", "const excluded = new Set();"],

    // I7 and I8: power scope and context
    ["state.powerDisplay = action.display ?? null;", "state.powerDisplay = null;"],
    ['addOutput("ZONE", activeZone.key, activeZone.outNums', 'addOutput("ZONE", activeZone.key, view.powerOutputs'],
    ['context.set("state",', 'context.set("extra", 1); context.set("state",', "initialize"],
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
