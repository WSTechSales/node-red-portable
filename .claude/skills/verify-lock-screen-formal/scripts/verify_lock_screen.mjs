#!/usr/bin/env node
// Exhaustive check of the Lock screen function node (components/lock-screen.json, avcomp_ls_fn).
// It runs the component's own `initialize` and `func` source, pulled out of the JSON.
// Usage: node verify_lock_screen.mjs [--self-test] [path/to/lock-screen.json]
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const repoRoot = path.resolve(import.meta.dirname, "../../../..");
const args = process.argv.slice(2);
const selfTest = args.includes("--self-test");
const componentPath = path.resolve(args.find((a) => !a.startsWith("--")) ?? path.join(repoRoot, "components/lock-screen.json"));

const KEYS = ["K1", "K2", "K3", "K4", "K5", "K6", "K7", "K8", "K9", "DEL", "ENTER"];
const UNLOCK_PAGE = "P3";
const RETURN_PAGE = "P1";
const PIN_RULE = /^[1-9]{4}$/; // the documented PIN rule, restated from components/README.md

class Violation extends Error {}

function loadSource(file) {
  const node = JSON.parse(fs.readFileSync(file, "utf8")).find((n) => n.id === "avcomp_ls_fn");
  if (!node) throw new Error(`node avcomp_ls_fn not found in ${file}`);
  return { func: node.func, initialize: node.initialize };
}

// One Lock screen instance: its own context store and its own env table (the subflow env vars).
function makeInstance(source, cfg) {
  const store = new Map();
  let sent = [];
  let status = null;
  const sandbox = {
    context: { get: (k) => store.get(k), set: (k, v) => store.set(k, v) },
    env: { get: (k) => cfg[k] },
    node: { send: (a) => sent.push(a), status: (s) => { status = s; } },
  };
  vm.createContext(sandbox);
  const init = new vm.Script(`(function(){ ${source.initialize}\n})`).runInContext(sandbox);
  const onMsg = new vm.Script(`(function(msg){ ${source.func}\n})`).runInContext(sandbox);
  return {
    cfg,
    init() { store.clear(); sent = []; status = null; init(); return { state: store.get("state"), status, sent }; },
    setState(s) { store.set("state", s === null ? null : { entry: s.entry, strikes: s.strikes }); },
    getState() { const s = store.get("state"); return s ? { entry: s.entry, strikes: s.strikes } : s; },
    press(p, ...event) { const ev = event.length ? event[0] : "Push"; return onMsg({ path: p, websocket: { originalData: { path: p, event: ev } } }); },
  };
}

const baseCfg = (pin, max, extra = {}) => ({ LOCK: "1", PIN: pin, MASK: true, MAX_TRIES: max, UNLOCK_PAGE, RETURN_PAGE, ...extra });
const keyPath = (lock, k) => `LOCK${lock}_${k}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const describeState = (s) => (s ? `entry "${s.entry}", ${s.strikes} strike(s)` : "blocked keypad");

// The specification. Given the keypad state and one key, say what must come out and what the state becomes.
// `out` is undefined for "nothing happens".
function spec(cfg, s, k) {
  const max = Number.isSafeInteger(Number(cfg.MAX_TRIES)) && Number(cfg.MAX_TRIES) > 0 ? Number(cfg.MAX_TRIES) : 3;
  const none = { out: undefined, next: { ...s } };
  let entry = s.entry, strikes = s.strikes, text2 = "", page, topic;
  if (k === "ENTER") {
    if (entry.length !== 4) return none;
    if (entry === String(cfg.PIN)) { topic = "unlocked"; page = cfg.UNLOCK_PAGE; strikes = 0; }
    else if (strikes + 1 >= max) { topic = "lockout"; page = cfg.RETURN_PAGE; strikes = 0; }
    else { strikes += 1; topic = "wrong"; text2 = `Wrong PIN, ${max - strikes} left`; }
    entry = "";
  } else if (k === "DEL") {
    entry = entry.slice(0, -1);
  } else {
    if (entry.length === 4) return none;
    entry += k[1];
  }
  const text1 = String(cfg.MASK) === "false" ? entry : "•".repeat(entry.length);
  const blank = { status: 1, text1: "", text2: "", value: "" };
  return {
    out: [{ payload: { ...blank, text1, text2 } }, page ? { payload: { ...blank, page } } : null, topic ? { topic } : null],
    next: { entry, strikes },
  };
}

// Named properties, checked on every single key press. Returns a message or null.
function violation(cfg, s, k, ret, next) {
  const typed = s.entry.length === 4;
  const exact = k === "ENTER" && typed && s.entry === String(cfg.PIN);
  const wrong = k === "ENTER" && typed && !exact;
  const lockout = wrong && s.strikes + 1 >= cfg.MAX_TRIES;
  const page = ret?.[1]?.payload?.page;
  const topic = ret?.[2]?.topic;
  if ((page === cfg.UNLOCK_PAGE) !== exact) return `P1 unlock page ${exact ? "was not sent for the exact PIN" : "was sent without Enter on exactly the PIN"}`;
  if ((topic === "unlocked") !== exact) return `P1 "unlocked" event ${exact ? "missing" : "sent"} (entry "${s.entry}", key ${k})`;
  if ((page === cfg.RETURN_PAGE) !== lockout) return `P2 return page ${lockout ? "was not sent on the final wrong entry" : "was sent before the MAX_TRIES-th consecutive wrong entry"} (strikes before: ${s.strikes}, MAX_TRIES ${cfg.MAX_TRIES})`;
  if (page !== undefined && page !== cfg.UNLOCK_PAGE && page !== cfg.RETURN_PAGE) return `P1/P2 unknown page "${page}" sent`;
  if (lockout && next?.strikes !== 0) return `P2 strikes were not reset after lockout (now ${next?.strikes})`;
  if (wrong && !lockout && next?.strikes !== s.strikes + 1) return `P2 wrong entry did not add exactly one strike (${s.strikes} -> ${next?.strikes})`;
  if (!wrong && next && next.strikes !== (exact ? 0 : s.strikes)) return `P3 strikes changed on ${k} without a wrong 4-digit Enter (${s.strikes} -> ${next.strikes})`;
  if (k === "ENTER" && !typed && (ret !== undefined || !same(next, s))) return `P3 a short Enter (entry "${s.entry}") produced output or changed state`;
  if (k !== "ENTER" && k !== "DEL" && typed && (ret !== undefined || !same(next, s))) return `P3 a digit past the fourth was not ignored (entry "${s.entry}", key ${k})`;
  if (!next || next.strikes < 0 || next.strikes >= cfg.MAX_TRIES) return `P2 strike count left 0..MAX_TRIES-1: ${JSON.stringify(next)}`;
  const want = spec(cfg, s, k);
  if (!same(ret, want.out)) return `display/output differs from the spec: got ${JSON.stringify(ret)}, expected ${JSON.stringify(want.out)}`;
  if (!same(next, want.next)) return `next state differs from the spec: got ${JSON.stringify(next)}, expected ${JSON.stringify(want.next)}`;
  return null;
}

const counts = {};
const tally = (name, n = 1) => { counts[name] = (counts[name] ?? 0) + n; };

function fail(cfg, keys, why) {
  const err = new Violation(why);
  err.cfg = cfg; err.keys = keys;
  throw err;
}

// Presses that do not belong to this keypad, or are malformed. `full` adds the long list for one pass per LOCK number.
function ignoredPresses(lock, full) {
  const other = String(Number(lock) + 1);
  const short = [`LOCK${other}_K1`, `LOCK${other}_ENTER`, `LOCK${lock}${lock}_K1`, `LOCK${lock}0_DEL`, `LOCK${lock}_K0`, `LOCK${lock}_K10`, `LOCK${lock}_`];
  if (!full) return short;
  return [
    ...short,
    ...KEYS.flatMap((k) => [`LOCK${other}_${k}`, `LOCK${lock}0_${k}`, `LOCK${lock}${lock}_${k}`]),
    `LOCK${lock}_ENTER2`, `lock${lock}_K1`, `XLOCK${lock}_K1`, `LOCK${lock}_K1 `, `LOCK0${lock}_K1`, `LOCK_K1`, `K1`, "", `LOCK${lock}_PIN`,
  ];
}

// Walk every keypad state reachable from power-up (every key sequence of any length) and check every key at every state.
function proveReachable(source, cfg, { foreign = "short" } = {}) {
  const inst = makeInstance(source, cfg);
  const boot = inst.init();
  if (!same(boot.state, { entry: "", strikes: 0 })) fail(cfg, [], `valid PIN did not start an empty keypad: ${JSON.stringify(boot.state)}`);
  const seen = new Map([["|0", { prev: null, key: null }]]);
  const queue = [{ entry: "", strikes: 0 }];
  const trail = (id, last) => {
    const keys = [last];
    for (let n = seen.get(id); n && n.prev !== null; n = seen.get(n.prev)) keys.unshift(n.key);
    return keys;
  };
  const ignored = foreign ? ignoredPresses(cfg.LOCK, foreign === "full") : [];
  while (queue.length) {
    const s = queue.shift();
    const id = `${s.entry}|${s.strikes}`;
    for (const k of KEYS) {
      inst.setState(s);
      const ret = inst.press(keyPath(cfg.LOCK, k));
      const next = inst.getState();
      tally("transitions");
      const why = violation(cfg, s, k, ret, next);
      if (why) fail(cfg, [...trail(id, k)], why);
      const nid = `${next.entry}|${next.strikes}`;
      if (!seen.has(nid)) { seen.set(nid, { prev: id, key: k }); queue.push(next); }
    }
    for (const p of ignored) {
      inst.setState(s);
      const ret = inst.press(p);
      tally("ignored presses");
      if (ret !== undefined || !same(inst.getState(), s)) fail(cfg, [...trail(id, p)], `P5 press "${p}" changed LOCK${cfg.LOCK}: ${describeState(inst.getState())}`);
    }
    for (const event of ["Release", "Slide", undefined, "push"]) {
      inst.setState(s);
      const ret = inst.press(keyPath(cfg.LOCK, "ENTER"), event);
      tally("ignored presses");
      if (ret !== undefined || !same(inst.getState(), s)) fail(cfg, [...trail(id, `ENTER as ${event}`)], `a ${event} event changed the keypad`);
    }
    inst.setState(s);
    if (inst.press(7) !== undefined || inst.press(undefined) !== undefined) fail(cfg, [...trail(id, "bad path")], "a non-string path produced output");
  }
  tally("states", seen.size);
}

// One PIN per equality pattern of its four positions (set partitions of 4: 15 patterns).
function pinPatterns() {
  const out = [];
  const go = (rgs) => {
    if (rgs.length === 4) { out.push(rgs.map((d) => d + 1).join("")); return; }
    for (let d = 0; d <= Math.max(-1, ...rgs) + 1; d++) go([...rgs, d]);
  };
  go([]);
  return out;
}
function allPins() {
  const pins = [];
  for (let n = 0; n < 9 ** 4; n++) pins.push(String(n.toString(9).padStart(4, "0")).replace(/./g, (c) => Number(c) + 1));
  return pins;
}

// Every PIN (all 6561) and every MAX_TRIES 1..5, on the entries that can distinguish a wrong implementation:
// empty, the PIN prefixes, the PIN, two different one-digit changes at each position, and unrelated entries;
// at strike counts 0 and MAX_TRIES-1 (the two ends, where an off-by-one shows).
function entriesNear(pin) {
  const set = new Set(["", "9999", "999", pin, pin.slice(0, 3), pin.slice(0, 2), pin.slice(0, 1), pin.slice(1), pin.split("").reverse().join("")]);
  for (let i = 0; i < 4; i++) for (const d of [Number(pin[i]) % 9 + 1, (Number(pin[i]) + 3) % 9 + 1]) set.add(pin.slice(0, i) + d + pin.slice(i + 1));
  return [...set];
}
function proveEveryPin(source) {
  for (const pin of allPins()) {
    for (let max = 1; max <= 5; max++) {
      const cfg = baseCfg(pin, max);
      const inst = makeInstance(source, cfg);
      for (const entry of entriesNear(pin)) {
        for (const strikes of new Set([0, max - 1])) {
          const s = { entry, strikes };
          for (const k of KEYS) {
            inst.setState(s);
            const ret = inst.press(keyPath(1, k));
            tally("transitions (all PINs)");
            const why = violation(cfg, s, k, ret, inst.getState());
            if (why) fail(cfg, [`[start: ${describeState(s)}]`, k], why);
          }
        }
      }
    }
  }
}

// Whole attempts, judged only from what the keypad sends out, by counting consecutive wrong entries by hand.
function attempts(pin) {
  const digits = pin.split("");
  const off = String(Number(pin[0]) % 9 + 1);
  const wrongEntry = [off, ...digits.slice(1)];
  return {
    RIGHT: { keys: [...digits, "ENTER"], kind: "right" },
    WRONG: { keys: [...wrongEntry, "ENTER"], kind: "wrong" },
    SHORT: { keys: [...digits.slice(0, 3), "ENTER", "DEL", "DEL", "DEL"], kind: "short" },
    OVERTYPED_WRONG: { keys: [...wrongEntry, "9", "1", "ENTER"], kind: "wrong" },
    DELETE_FIX: { keys: [...digits.slice(0, 3), off, "DEL", digits[3], "ENTER"], kind: "right" },
  };
}
function proveAttempts(source, pin, max) {
  const cfg = baseCfg(pin, max);
  const inst = makeInstance(source, cfg);
  inst.init();
  const macros = Object.entries(attempts(pin));
  const depth = max + 1;
  const walk = (history, consecutive, state) => {
    if (history.length === depth) return;
    for (const [name, { keys, kind }] of macros) {
      inst.setState(state);
      const events = [];
      for (const k of keys) {
        const ret = inst.press(keyPath(1, k.length === 1 ? "K" + k : k));
        tally("attempt key presses");
        if (ret?.[1] || ret?.[2]) events.push({ page: ret[1]?.payload.page, topic: ret[2]?.topic });
      }
      const trail = [...history, name];
      let want, nextConsecutive = consecutive;
      if (kind === "right") { want = [{ page: UNLOCK_PAGE, topic: "unlocked" }]; nextConsecutive = 0; }
      else if (kind === "short") want = [];
      else if (consecutive + 1 === max) { want = [{ page: RETURN_PAGE, topic: "lockout" }]; nextConsecutive = 0; }
      else { want = [{ page: undefined, topic: "wrong" }]; nextConsecutive = consecutive + 1; }
      if (!same(events, want)) fail(cfg, trail, `attempt sequence ${trail.join(" > ")}: after ${consecutive} consecutive wrong entries expected ${JSON.stringify(want)}, got ${JSON.stringify(events)}`);
      tally("attempt sequences");
      walk(trail, nextConsecutive, inst.getState());
    }
  };
  walk([], 0, { entry: "", strikes: 0 });
}

// A PIN outside ^[1-9]{4}$ blocks the keypad: no key produces anything, so nothing can unlock.
function proveInvalidPins(source) {
  const special = [undefined, null, "", "0000", "1230", "123", "12345", "12a4", " 1234", "1234 ", "1234\n", "１２３４", 12345, {}, []];
  const alphabet = ["0", "1", "9", "a", " "];
  const bulk = [];
  const grow = (s, n) => { bulk.push(s); if (n) for (const c of alphabet) grow(s + c, n - 1); };
  grow("", 5);
  const prove = (pin, deep) => {
    const cfg = baseCfg(pin, 3);
    const inst = makeInstance(source, cfg);
    const boot = inst.init();
    tally("PIN values");
    if (PIN_RULE.test(String(pin))) {
      if (!same(boot.state, { entry: "", strikes: 0 })) fail(cfg, [], `valid PIN ${JSON.stringify(pin)} did not start the keypad`);
      return;
    }
    if (boot.state !== null || boot.status?.text !== "PIN config error" || boot.sent.length !== 1 || boot.sent[0][3]?.payload?.text !== "PIN config error")
      fail(cfg, [], `invalid PIN ${JSON.stringify(pin)} did not block the keypad with "PIN config error"`);
    const go = (keys) => {
      if (keys.length) {
        const ret = inst.press(keyPath(1, keys.at(-1)));
        tally("blocked presses");
        if (ret !== undefined) fail(cfg, keys, `invalid PIN ${JSON.stringify(pin)} still produced output: ${JSON.stringify(ret)}`);
      }
      if (keys.length < deep) for (const k of KEYS) go([...keys, k]);
    };
    go([]);
  };
  for (const pin of special) prove(pin, 4);
  for (const pin of bulk) prove(pin, 1);
}

// Two keypads on one panel (and a different LOCK number that is a prefix of the other): every key goes to both
// instances; each must behave exactly as if it alone had received only its own keypad's presses.
function proveIsolation(source, a, b) {
  const inA = makeInstance(source, a), inB = makeInstance(source, b);
  const soloA = makeInstance(source, a), soloB = makeInstance(source, b);
  const label = (n) => `LOCK${n}`;
  const step = (p, own) => {
    const ra = inA.press(p), rb = inB.press(p);
    const sa = own === a.LOCK ? soloA.press(p) : undefined;
    const sb = own === b.LOCK ? soloB.press(p) : undefined;
    tally("interleaved presses");
    if (!same(ra, sa) || !same(inA.getState(), soloA.getState())) return `${label(a.LOCK)} reacted differently when it also saw ${label(b.LOCK)} presses (key ${p})`;
    if (!same(rb, sb) || !same(inB.getState(), soloB.getState())) return `${label(b.LOCK)} reacted differently when it also saw ${label(a.LOCK)} presses (key ${p})`;
    return null;
  };
  const reset = () => { for (const i of [inA, inB, soloA, soloB]) i.init(); };
  const snap = () => [inA, inB, soloA, soloB].map((i) => i.getState());
  const restore = (ss) => [inA, inB, soloA, soloB].forEach((i, n) => i.setState(ss[n]));
  const presses = [...KEYS.map((k) => [keyPath(a.LOCK, k), a.LOCK]), ...KEYS.map((k) => [keyPath(b.LOCK, k), b.LOCK])];
  // (1) every interleaving of single keys up to 4 presses
  reset();
  const rawWalk = (trail, ss, depth) => {
    for (const [p, own] of presses) {
      restore(ss);
      const why = step(p, own);
      if (why) fail({ a, b }, [...trail, p], `P5 ${why}`);
      if (depth > 1) rawWalk([...trail, p], snap(), depth - 1);
    }
  };
  rawWalk([], snap(), 4);
  // (2) every interleaving of whole attempts, up to 8 attempts, so strikes pile up on both keypads
  const attemptsA = attempts(a.PIN), attemptsB = attempts(b.PIN);
  const macros = [["A:RIGHT", a.LOCK, attemptsA.RIGHT], ["A:WRONG", a.LOCK, attemptsA.WRONG], ["B:RIGHT", b.LOCK, attemptsB.RIGHT], ["B:WRONG", b.LOCK, attemptsB.WRONG]];
  const macroWalk = (trail, ss, depth) => {
    for (const [name, lock, { keys }] of macros) {
      restore(ss);
      for (const k of keys) {
        const why = step(keyPath(lock, k.length === 1 ? "K" + k : k), lock);
        if (why) fail({ a, b }, [...trail, name], `P5 ${why}`);
      }
      if (depth > 1) macroWalk([...trail, name], snap(), depth - 1);
    }
  };
  reset();
  macroWalk([], snap(), 8);
}

function verifyAll(source, { quiet = true } = {}) {
  for (const k of Object.keys(counts)) delete counts[k];
  const t0 = Date.now();
  const lap = (name) => { if (!quiet) console.log(`  ${name} done at ${((Date.now() - t0) / 1000).toFixed(1)}s`); };
  const patterns = pinPatterns();
  // Cheapest tiers first, so a break is usually found in seconds.
  for (const pin of patterns) for (let max = 1; max <= 5; max++) proveAttempts(source, pin, max);
  lap("attempt sequences");
  proveInvalidPins(source);
  lap("invalid PINs");
  proveIsolation(source, baseCfg("1234", 2), baseCfg("4321", 3, { LOCK: "2" }));
  proveIsolation(source, baseCfg("1234", 2), baseCfg("1234", 2, { LOCK: "2" }));
  proveIsolation(source, baseCfg("1234", 2, { LOCK: "1" }), baseCfg("1234", 2, { LOCK: "11" }));
  lap("two instances");
  for (const pin of patterns) for (let max = 1; max <= 5; max++) proveReachable(source, baseCfg(pin, max), { foreign: pin === "1234" && max === 3 ? "full" : "short" });
  for (const mask of [false, "false"]) proveReachable(source, baseCfg("1234", 3, { MASK: mask }), { foreign: false });
  for (const lock of ["2", "12"]) proveReachable(source, baseCfg("5678", 3, { LOCK: lock }), { foreign: "full" });
  lap("reachable-state proof");
  proveEveryPin(source);
  lap("every PIN");
}

// Deliberate breaks of the real code. Each must be caught, so a pass cannot mean the check went blind.
const MUTANTS = [
  ["unlock on 3 matching digits", "func", 'state.entry === String(env.get("PIN"))', 'state.entry.slice(0, 3) === String(env.get("PIN")).slice(0, 3)'],
  ["lockout one strike late", "func", "++state.strikes >= max", "++state.strikes > max"],
  ["lockout one strike early", "func", "++state.strikes >= max", "++state.strikes >= max - 1 && max > 1"],
  ["strikes survive lockout", "func", 'page = env.get("RETURN_PAGE");\n        state.strikes = 0;', 'page = env.get("RETURN_PAGE");'],
  ["strikes survive unlock", "func", 'page = env.get("UNLOCK_PAGE");\n        state.strikes = 0;', 'page = env.get("UNLOCK_PAGE");'],
  ["short Enter counts as a strike", "func", "if (state.entry.length !== 4) return;", ""],
  ["fifth digit accepted", "func", "if (state.entry.length === 4) return;", ""],
  ["Release also types", "func", 'event !== "Push" ||', ""],
  ["other keypad's presses accepted", "func", "key[1] !== String(env.get(\"LOCK\"))", "false"],
  ["lock number matched as prefix", "func", "/^LOCK([1-9]\\d*)_(K[1-9]|DEL|ENTER)$/", "/^LOCK([1-9]\\d*?)\\d*_(K[1-9]|DEL|ENTER)$/"],
  ["wrong entry not cleared", "func", 'state.entry = "";\n} else if', "} else if"],
  ["Delete removes the first digit", "func", "slice(0, -1)", "slice(1)"],
  ["mask shows digits", "func", 'String(env.get("MASK")) === "false"', "true"],
  ["unlock and return pages swapped", "func", 'page = env.get("UNLOCK_PAGE");', 'page = env.get("RETURN_PAGE");'],
  ["PIN rule allows 0", "initialize", "/^[1-9]{4}$/", "/^[0-9]{4}$/"],
  ["PIN rule unanchored", "initialize", "/^[1-9]{4}$/", "/[1-9]{4}/"],
  ["invalid PIN still starts the keypad", "initialize", 'context.set("state", valid ? { entry: "", strikes: 0 } : null);', 'context.set("state", { entry: "", strikes: 0 });'],
];

function runSelfTest(source) {
  let missed = 0;
  for (const [name, part, from, to] of MUTANTS) {
    if (!source[part].includes(from)) { console.error(`STALE MUTANT "${name}": text not found in ${part}; update MUTANTS in this script`); missed++; continue; }
    const broken = { ...source, [part]: source[part].replace(from, to) };
    try { verifyAll(broken); console.error(`MISSED: "${name}" passed the check`); missed++; }
    catch (e) { console.log(`caught "${name}": ${e.message.slice(0, 110)}`); }
  }
  if (missed) process.exit(1);
  console.log(`PASS: all ${MUTANTS.length} deliberate breaks were caught.`);
}

const source = loadSource(componentPath);
const rel = path.relative(repoRoot, componentPath);
if (selfTest) runSelfTest(source);
else {
  try {
    verifyAll(source, { quiet: !process.env.VERBOSE });
  } catch (e) {
    if (!(e instanceof Violation)) throw e;
    console.error("COUNTEREXAMPLE FOUND:");
    console.error("Config:", JSON.stringify(e.cfg));
    console.error("Keys from power-up:", e.keys.join(" "));
    console.error("Violation:", e.message);
    process.exit(1);
  }
  const total = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ");
  console.log(`PASS: ${rel} holds on every reachable keypad state for PIN patterns x MAX_TRIES 1..5, on every PIN, and on all two-keypad interleavings checked (${total}) with 0 violations.`);
}
