#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const repoRoot = path.resolve(import.meta.dirname, "../../../..");
const componentPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(repoRoot, "components/expect-confirm.json");

const flow = JSON.parse(fs.readFileSync(componentPath, "utf8"));
const fnNode = flow.find((n) => n.id === "avcomp_ec_fn");
if (!fnNode) {
  console.error(`FAIL: Node avcomp_ec_fn not found in ${componentPath}`);
  process.exit(1);
}

function createHarness() {
  const store = new Map();
  let nextTimerId = 1;
  const timers = new Map(); // id -> { fn, cancelled }
  let sent = [];
  let statuses = [];

  const context = {
    get: (k) => store.get(k),
    set: (k, v) => store.set(k, v),
  };
  const env = {
    get: (k) => (k === "DEFAULT_TIMEOUT_MS" ? 8000 : undefined),
  };
  const RED = {
    util: {
      cloneMessage: (m) => structuredClone(m),
    },
  };
  const node = {
    send: (arr) => sent.push(arr),
    status: (s) => statuses.push(s),
  };

  const sandbox = {
    context,
    env,
    RED,
    node,
    setTimeout: (fn, _ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, cancelled: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = timers.get(id);
      if (t) t.cancelled = true;
    },
    Number,
    Object,
    Array,
    String,
  };
  vm.createContext(sandbox);

  const initFn = new vm.Script(`(function(){ ${fnNode.initialize} })`);
  const onMsgFn = new vm.Script(`(function(msg){ ${fnNode.func} })`);
  const finFn = new vm.Script(`(function(){ ${fnNode.finalize} })`);

  const runInit = initFn.runInContext(sandbox);
  const runMsg = onMsgFn.runInContext(sandbox);
  const runFin = finFn.runInContext(sandbox);

  runInit();
  // Drain init timer (0ms status timer)
  for (const [id, t] of timers.entries()) {
    if (!t.cancelled) {
      t.cancelled = true;
      t.fn();
    }
  }
  sent = [];
  statuses = [];

  return {
    sendMsg(topic, payload) {
      sent = [];
      statuses = [];
      const ret = runMsg({ topic, payload });
      if (ret) sent.push(ret);
      return { sent, statuses };
    },
    fireTimer(id) {
      sent = [];
      statuses = [];
      const t = timers.get(id);
      if (!t || t.cancelled) return { sent, statuses };
      t.cancelled = true;
      t.fn();
      return { sent, statuses };
    },
    finalize() {
      sent = [];
      statuses = [];
      runFin();
    },
    activeTimers() {
      return [...timers.entries()].filter(([, t]) => !t.cancelled).map(([id]) => id);
    },
    snapshot() {
      return {
        pending: structuredClone(
          Object.fromEntries(
            Object.entries(store.get("pending") || {}).map(([k, v]) => [k, { value: v.value, timer: v.timer }]),
          ),
        ),
        real: structuredClone(store.get("real") || {}),
      };
    },
  };
}

function deepEq(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function checkTrace(trace) {
  const h = createHarness();
  // Reference model per key
  const refPending = new Map(); // key -> expected value
  const refReal = new Map();    // key -> real value

  for (let i = 0; i < trace.length; i++) {
    const step = trace[i];
    if (step.type === "expect") {
      const { key, value } = step;
      const beforeOtherPending = [...refPending.entries()].filter(([k]) => k !== key);
      const { sent, statuses } = h.sendMsg("expect", { key, value });
      refPending.set(key, value);

      const showMsgs = sent.map((s) => s[0]).filter(Boolean);
      const timeoutMsgs = sent.map((s) => s[1]).filter(Boolean);
      if (timeoutMsgs.length !== 0) {
        return `Step ${i} expect(${key},${value}): unexpected Timed out emission`;
      }
      if (showMsgs.length !== 1 || !deepEq(showMsgs[0].payload, { key, value, pending: true })) {
        return `Step ${i} expect(${key},${value}): expected Show {key:${key},value:${value},pending:true}, got ${JSON.stringify(showMsgs.map((m) => m.payload))}`;
      }
      const active = h.activeTimers();
      if (active.length !== refPending.size) {
        return `Step ${i} expect(${key},${value}): active timers=${active.length}, expected=${refPending.size} (timer leak or missing timer)`;
      }
      const lastStatus = statuses[statuses.length - 1];
      if (!lastStatus || lastStatus.text !== `${refPending.size} pending`) {
        return `Step ${i} expect(${key},${value}): bad status ${JSON.stringify(lastStatus)}`;
      }
      const snap = h.snapshot();
      for (const [ok, ov] of beforeOtherPending) {
        if (!snap.pending[ok] || !deepEq(snap.pending[ok].value, ov)) {
          return `Step ${i} expect(${key},${value}): key isolation violated for ${ok}`;
        }
      }
    } else if (step.type === "state") {
      const { key, value } = step;
      const { sent, statuses } = h.sendMsg("state", { key, value });
      refReal.set(key, value);
      const showMsgs = sent.map((s) => s[0]).filter(Boolean);
      const timeoutMsgs = sent.map((s) => s[1]).filter(Boolean);
      if (timeoutMsgs.length !== 0) {
        return `Step ${i} state(${key},${value}): unexpected Timed out emission`;
      }

      if (!refPending.has(key)) {
        if (showMsgs.length !== 1 || !deepEq(showMsgs[0].payload, { key, value, pending: false })) {
          return `Step ${i} state(${key},${value}) [idle]: expected pass-through Show, got ${JSON.stringify(showMsgs.map((m) => m.payload))}`;
        }
      } else if (deepEq(refPending.get(key), value)) {
        refPending.delete(key);
        if (showMsgs.length !== 1 || !deepEq(showMsgs[0].payload, { key, value, pending: false })) {
          return `Step ${i} state(${key},${value}) [confirm]: expected confirm Show, got ${JSON.stringify(showMsgs.map((m) => m.payload))}`;
        }
        const lastStatus = statuses[statuses.length - 1];
        if (!lastStatus || lastStatus.text !== `${refPending.size} pending`) {
          return `Step ${i} state(${key},${value}) [confirm]: bad status ${JSON.stringify(lastStatus)}`;
        }
      } else {
        if (showMsgs.length !== 0) {
          return `Step ${i} state(${key},${value}) [pending mismatch]: differing state leaked to Show: ${JSON.stringify(showMsgs.map((m) => m.payload))}`;
        }
      }

      if (h.activeTimers().length !== refPending.size) {
        return `Step ${i} state(${key},${value}): active timers=${h.activeTimers().length}, expected=${refPending.size}`;
      }
    } else if (step.type === "timeout") {
      const snapBefore = h.snapshot();
      const targetEntry = Object.entries(snapBefore.pending).find(([, v]) => v.timer === step.timerId);
      const { sent, statuses } = h.fireTimer(step.timerId);
      const showMsgs = sent.map((s) => s[0]).filter(Boolean);
      const timeoutMsgs = sent.map((s) => s[1]).filter(Boolean);

      if (!targetEntry) {
        if (showMsgs.length !== 0 || timeoutMsgs.length !== 0) {
          return `Step ${i} timeout(${step.timerId}): stale timer fired and emitted!`;
        }
      } else {
        const [key, entry] = targetEntry;
        const expected = entry.value;
        const actual = refReal.has(key) ? refReal.get(key) : undefined;
        refPending.delete(key);
        if (timeoutMsgs.length !== 1 || timeoutMsgs[0].payload.key !== key || !deepEq(timeoutMsgs[0].payload.expected, expected) || !deepEq(timeoutMsgs[0].payload.actual, actual)) {
          return `Step ${i} timeout(${key}): bad Timed out payload ${JSON.stringify(timeoutMsgs.map((m) => m.payload))}`;
        }
        if (showMsgs.length !== 1 || showMsgs[0].payload.key !== key || !deepEq(showMsgs[0].payload.value, actual) || showMsgs[0].payload.pending !== false) {
          return `Step ${i} timeout(${key}): bad fallback Show payload ${JSON.stringify(showMsgs.map((m) => m.payload))}`;
        }
        const lastStatus = statuses[statuses.length - 1];
        if (!lastStatus || lastStatus.text !== `${refPending.size} pending`) {
          return `Step ${i} timeout(${key}): bad status ${JSON.stringify(lastStatus)}`;
        }
      }
    }
  }

  h.finalize();
  if (h.activeTimers().length !== 0) {
    return `After finalize: ${h.activeTimers().length} timers still active`;
  }
  const snapEnd = h.snapshot();
  if (Object.keys(snapEnd.pending).length !== 0 || Object.keys(snapEnd.real).length !== 0) {
    return `After finalize: context not cleared`;
  }
  return null;
}

let tracesChecked = 0;

function explore(trace, depth, maxDepth, keys, values) {
  const err = checkTrace(trace);
  tracesChecked++;
  if (err) {
    console.error("COUNTEREXAMPLE FOUND:");
    console.error("Trace:", JSON.stringify(trace));
    console.error("Violation:", err);
    process.exit(1);
  }
  if (depth >= maxDepth) return;

  // Replay to discover currently active timers for branching
  const h = createHarness();
  for (const s of trace) {
    if (s.type === "expect") h.sendMsg("expect", { key: s.key, value: s.value });
    else if (s.type === "state") h.sendMsg("state", { key: s.key, value: s.value });
    else if (s.type === "timeout") h.fireTimer(s.timerId);
  }
  const activeTimers = h.activeTimers();

  for (const key of keys) {
    for (const value of values) {
      explore([...trace, { type: "expect", key, value }], depth + 1, maxDepth, keys, values);
      explore([...trace, { type: "state", key, value }], depth + 1, maxDepth, keys, values);
    }
  }
  for (const timerId of activeTimers) {
    explore([...trace, { type: "timeout", timerId }], depth + 1, maxDepth, keys, values);
  }
}

// 1) Exhaustive single-key interleavings up to length 5 (expect, state, timeout)
explore([], 0, 5, ["k1"], ["v1", "v2"]);
const singleKeyTraces = tracesChecked;

// 2) Exhaustive two-key interleavings up to length 3 (key isolation + multi-pending)
explore([], 0, 3, ["k1", "k2"], ["v1", "v2"]);
const totalTraces = tracesChecked;

console.log(
  `PASS: Checked ${totalTraces} reachable traces (${singleKeyTraces} single-key depth<=5, ${totalTraces - singleKeyTraces} two-key depth<=3) on ${path.relative(repoRoot, componentPath)} with 0 violations.`,
);
