"use strict";

const DEFAULT_TIMEOUT_MS = 2000;
const NO_SEND_MARGIN_MS = 100;

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function readEnvDefaults(template) {
  const defaults = {};
  for (const entry of template.env || []) {
    defaults[entry.name] = entry.type === "num" ? Number(entry.value) : entry.value;
  }
  return defaults;
}

function createWaiter(defaultTimeoutMs = DEFAULT_TIMEOUT_MS) {
  const listeners = new Set();

  function notify() {
    for (const listener of [...listeners]) {
      listener();
    }
  }

  function waitFor(predicate, label, timeoutMs = defaultTimeoutMs) {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        listeners.delete(check);
      };
      const check = () => {
        let ok;
        try {
          ok = predicate();
        } catch (err) {
          cleanup();
          reject(err);
          return;
        }
        if (ok) {
          cleanup();
          resolve();
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out after ${timeoutMs} ms waiting for ${label}`));
      }, timeoutMs);
      listeners.add(check);
    });
  }

  return { notify, waitFor };
}

module.exports = { DEFAULT_TIMEOUT_MS, NO_SEND_MARGIN_MS, wait, readEnvDefaults, createWaiter };
