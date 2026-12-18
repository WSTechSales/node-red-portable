#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith("--")) ??
  path.resolve(import.meta.dirname, "../../../../components/lock-screen.json");
const source = JSON.parse(fs.readFileSync(file)).find(n => n.id === "avcomp_ls_fn");

function pinPatterns() {
  const out = [];
  const go = (rgs) => {
    if (rgs.length === 4) { out.push(rgs.map((d) => d).join("")); return; }
    for (let d = 0; d <= Math.max(-1, ...rgs) + 1; d++) go([...rgs, d]);
  };
  go([]);
  return out;
}
function allPins() {
  const pins = [];
  for (let n = 0; n < 10 ** 4; n++) pins.push(String(n).padStart(4, "0"));
  return pins;
}

// Every PIN (all 10000) and every MAX_TRIES 1..5, on the entries that can distinguish a wrong implementation:
// empty, the PIN prefixes, the PIN, two different one-digit changes at each position, and unrelated entries;
// at strike counts 0 and MAX_TRIES-1 (the two ends, where an off-by-one shows).
function entriesNear(pin) {
  const set = new Set(["", "9999", "0000", "999", pin, pin.slice(0, 3), pin.slice(0, 2), pin.slice(0, 1), pin.slice(1), pin.split("").reverse().join("")]);
  for (let i = 0; i < 4; i++) for (const d of [(Number(pin[i]) + 1) % 10, (Number(pin[i]) + 4) % 10]) set.add(pin.slice(0, i) + d + pin.slice(i + 1));
  return [...set];
}

// Execute the shipped Function bodies with a virtual clock. Each transition
// starts with fresh timers. Tap, hold, idle and cooldown also exercise callbacks.
function verify({ func, initialize }, quick = false) {
  const cfg = { LOCK: "1", PIN: "1234", MASK: true, MAX_TRIES: 3, PROMPT: "Code",
    LOCK_PAGE: "P2", RETURN_PAGE: "", UNLOCK_PAGE: "P3", CLEAR_MS: 20000,
    HOLD_MS: 600, LOCKOUT_MS: 30000 };
  let state, result, now, checks = 0;
  const timers = new Map();
  const sandbox = vm.createContext({
    env: { get: k => cfg[k] },
    context: { get: () => state, set: (_, s) => { state = s; } },
    node: { send: r => { result = r; }, status() {} },
    Date: { now: () => now },
    setTimeout(fn, delay) { timers.set(fn, now + delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  const init = vm.compileFunction(initialize, [], { parsingContext: sandbox });
  const run = vm.compileFunction(func, ["msg"], { parsingContext: sandbox });
  function press(key, event = "Push", lock = "1") {
    result = null;
    run({ path: "LOCK" + lock + "_" + key, websocket: { originalData: { event } } });
  }
  function tick(ms) {
    now += ms;
    for (const [fn, due] of timers) if (due <= now) {
      timers.delete(fn);
      fn();
    }
  }
  function reset(entry, strikes, unlocked = false) {
    now = 100;
    timers.clear();
    state = { entry, strikes, unlocked };
  }
  function expect(entry, strikes, topic, page, error) {
    checks++;
    const display = result?.[0]?.payload;
    const text = error || (cfg.MASK ? "•".repeat(entry.length) : entry) || "Code";
    assert.equal(state.entry, entry);
    assert.equal(state.strikes, strikes);
    assert.equal(result?.[2]?.topic, topic);
    assert.equal(result?.[1]?.payload.page, page);
    assert.equal(display?.text1, text);
    assert.equal(display.status, error ? 2 : 1);
    if (page) assert.equal(result[1].payload.text1, text);
  }
  function digit(entry, strikes, d) {
    reset(entry, strikes);
    press("K" + d);
    const attempt = entry + d;
    if (attempt.length < 4) expect(attempt, strikes);
    else if (attempt === cfg.PIN) {
      expect("", 0, "unlocked", "P3");
      assert.equal(state.unlocked, true);
    } else if (strikes + 1 === cfg.MAX_TRIES)
      expect("", strikes + 1, "lockout", cfg.RETURN_PAGE || undefined, "Too many tries, wait 30 s");
    else expect("", strikes + 1, "wrong", undefined, "Wrong PIN, " + (cfg.MAX_TRIES - strikes - 1) + " left");
  }
  for (const pin of ["", "123", "12345", "123a", "abcd", " 1234"]) {
    cfg.PIN = pin;
    init();
    press("K1");
    assert.equal(state, null);
    assert.equal(result, null);
  }
  cfg.PIN = "0120";
  init();
  assert.ok(state);
  assert.equal(state.unlocked, false);
  expect("", 0);
  cfg.PIN = "1234";
  init();
  assert.equal(state.unlocked, false);
  expect("", 0);
  const prefixes = ["", ...new Set(allPins().flatMap(p => [p[0], p.slice(0, 2), p.slice(0, 3)]))];
  for (const parent of ["", "P1"]) {
    cfg.RETURN_PAGE = parent;
    digit("999", 2, 9);
    for (let seconds = 30; seconds > 0; seconds--) {
      for (const key of ["K1", "DEL", "BACK", "RELOCK", "OPEN"]) {
        press(key);
        assert.equal(result, null);
      }
      state.unlocked = true;
      press("OPEN");
      assert.equal(result, null);
      state.unlocked = false;
      tick(1000);
      if (seconds > 1) expect("", 3, undefined, undefined, "Too many tries, wait " + (seconds - 1) + " s");
      else expect("", 0);
    }
    assert.ok(!state.until);
    for (const entry of quick ? ["", "1", "12", "123", "999"] : prefixes) {
      for (let s = 0; s < 3; s++) {
        for (let d = 0; d <= 9; d++) digit(entry, s, d);
        reset(entry, s);
        press("DEL");
        tick(599);
        press("DEL", "Release");
        expect(entry.slice(0, -1), s);
        reset(entry, s);
        press("DEL");
        tick(600);
        expect("", s);
        reset(entry, s, false);
        press("OPEN");
        assert.equal(result, null);
        assert.equal(state.unlocked, false);
        reset(entry, s, true);
        press("OPEN", "Release");
        assert.equal(result, null);
        press("OPEN");
        expect("", s, "opened", "P3");
        assert.equal(state.unlocked, true);
        reset(entry, s, true);
        press("BACK");
        if (parent) expect("", s, "back", parent);
        else assert.equal(result, null);
        assert.equal(state.unlocked, true);
        press("RELOCK");
        expect("", s, "relock", "P2");
        assert.equal(state.unlocked, false);
        press("OPEN");
        assert.equal(result, null);
        press("K1", "Push", "2");
        assert.equal(result, null);
        if (entry.length < 3) {
          digit(entry, s, 1);
          tick(20000);
          expect("", s);
        }
      }
    }
  }
  if (!quick) {
    for (const pin of pinPatterns()) {
      cfg.PIN = pin;
      for (const prefix of prefixes) for (let d = 0; d <= 9; d++) digit(prefix, 1, d);
    }
    for (const pin of allPins()) {
      cfg.PIN = pin;
      for (let max = 1; max <= 5; max++) {
        cfg.MAX_TRIES = max;
        for (const attempt of entriesNear(pin)) {
          if (!attempt.length) continue;
          for (const strikes of [0, max - 1]) digit(attempt.slice(0, -1), strikes, attempt.at(-1));
        }
      }
    }
  }
  return checks;
}

console.log("PASS", verify(source), "transition checks");
if (args.includes("--self-test")) {
  const breaks = [
    ["state.entry.length === 4", "state.entry.length === 3"],
    ["state.entry === String", "state.entry !== String"],
    ["++state.strikes >= max", "++state.strikes > max"],
    ["state.until ||", "false ||"],
    ["countdown(parent", 'countdown("P1"'],
    ["Math.ceil(left / 1000)", "0"],
    ["state.strikes = 0", "state.strikes = 1"],
    ['action === "BACK" && !parent', "false"],
    ['action === "RELOCK" ? env.get("LOCK_PAGE") : (parent || env.get("LOCK_PAGE"))', "parent"],
    ["slice(0, -1)", "slice(0, -2)"],
    ['Number(env.get("HOLD_MS"))', "601"],
    ["idle > 0", "false"],
    ["error ? 2", "error ? 1"],
    ["key[1] !==", "key[1] ==="],
    ["state.unlocked = true", "state.unlocked = false"],
    ["state.unlocked = false", "state.unlocked = true"],
    ['action === "OPEN" && !state.unlocked', "false"],
    ["unlocked: false", "unlocked: true", "initialize"],
    ["[0-9]{4}", "[1-9]{4}", "initialize"],
  ];
  for (const [from, to, part = "func"] of breaks) {
    assert.ok(source[part].includes(from), "stale break " + from);
    assert.throws(() => verify({ ...source, [part]: source[part].replace(from, to) }, true),
      assert.AssertionError, "missed " + from);
  }
  console.log("PASS", breaks.length, "deliberate breaks caught");
}
