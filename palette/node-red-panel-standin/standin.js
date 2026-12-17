"use strict";

const fs = require("fs");
const path = require("path");

const FEEDBACK_FIELDS = ["status", "text1", "text2", "value", "page"];

// Module-level registry
const commandNodes = new Map(); // `${tpId}::${path}` -> Array<node>
let feedbackNodes = [];
let panels = {};
let manifests = {};
let activeRED = null;
const activeTimers = new Set();
const registeredAdmins = new WeakSet();

function warnLog(msg) {
  if (activeRED && activeRED.log && typeof activeRED.log.warn === "function") {
    activeRED.log.warn(msg);
  } else {
    console.warn(msg);
  }
}

function cmdKey(tpId, btnPath) {
  return `${String(tpId)}::${String(btnPath)}`;
}

function isPlainObject(val) {
  return (
    val !== null &&
    typeof val === "object" &&
    !Array.isArray(val) &&
    !Buffer.isBuffer(val) &&
    Object.prototype.toString.call(val) === "[object Object]"
  );
}

function loadManifests(dir) {
  const targetDir = dir || process.env.STANDIN_PANEL_DIR || "/data/panels";
  const next = {};
  let entries;
  try {
    entries = fs.readdirSync(targetDir);
  } catch (_err) {
    manifests = next;
    return 0;
  }

  let count = 0;
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    const fullPath = path.join(targetDir, name);
    try {
      const raw = fs.readFileSync(fullPath, "utf8");
      const data = JSON.parse(raw);
      if (!isPlainObject(data) || data.tpId === undefined || data.tpId === null) {
        warnLog(`Skipping manifest ${fullPath}: missing tpId`);
        continue;
      }
      next[String(data.tpId)] = data;
      count += 1;
    } catch (err) {
      warnLog(`Skipping invalid panel manifest ${fullPath}: ${err.message}`);
    }
  }

  manifests = next;
  return count;
}

function reset() {
  for (const timer of activeTimers) {
    clearTimeout(timer);
  }
  activeTimers.clear();
  commandNodes.clear();
  feedbackNodes = [];
  panels = {};
  manifests = {};
}

// Fallback JSON body parser if RED.httpAdmin lacks one (e.g. in test-helper)
function parseJsonBody(req, res, next) {
  if (req.body !== undefined) {
    return next();
  }
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    if (!raw) {
      req.body = {};
      return next();
    }
    try {
      req.body = JSON.parse(raw);
      return next();
    } catch (_err) {
      return res.status(400).json({ error: "Invalid JSON body" });
    }
  });
  req.on("error", (err) => next(err));
}

function getCommandTargets(tpId, btnPath) {
  if (tpId === undefined || tpId === null || btnPath === undefined || btnPath === null) {
    return [];
  }
  return commandNodes.get(cmdKey(tpId, btnPath)) || [];
}

function registerHttpApi(RED) {
  const admin = RED.httpAdmin;
  if (!admin || registeredAdmins.has(admin)) {
    return;
  }
  registeredAdmins.add(admin);

  const needsPerm = (perm) =>
    RED.auth && typeof RED.auth.needsPermission === "function"
      ? RED.auth.needsPermission(perm)
      : (_req, _res, next) => next();

  admin.post(
    "/panel-standin/event",
    needsPerm("panel-standin.write"),
    parseJsonBody,
    (req, res) => {
      const { tpId, path: btnPath, event, value } = req.body || {};
      const targets = getCommandTargets(tpId, btnPath);
      if (targets.length === 0) {
        return res.status(404).json({ error: "No matching ui command node" });
      }
      for (const node of targets.slice()) {
        node._deliver({ event, value });
      }
      return res.status(200).json({ delivered: targets.length });
    }
  );

  admin.post(
    "/panel-standin/press",
    needsPerm("panel-standin.write"),
    parseJsonBody,
    (req, res) => {
      const { tpId, path: btnPath } = req.body || {};
      const targets = getCommandTargets(tpId, btnPath);
      if (targets.length === 0) {
        return res.status(404).json({ error: "No matching ui command node" });
      }

      if (targets.every((node) => node._meta.buttonType === "Slider")) {
        return res
          .status(400)
          .json({ error: "use /panel-standin/event with event Slide for sliders" });
      }

      let holdMs =
        req.body && req.body.holdMs !== undefined ? Number(req.body.holdMs) : 100;
      if (!Number.isFinite(holdMs) || holdMs < 0) holdMs = 100;
      if (holdMs > 15000) holdMs = 15000;

      const deliveredTargets = [];
      for (const node of targets.slice()) {
        if (node._meta.buttonType === "Slider") continue;
        if (node._deliver({ event: "Push" })) {
          deliveredTargets.push(node);
        }
      }

      if (deliveredTargets.length > 0) {
        const timer = setTimeout(() => {
          activeTimers.delete(timer);
          for (const node of deliveredTargets) {
            node._deliver({ event: "Release" });
          }
        }, holdMs);
        if (typeof timer.unref === "function") timer.unref();
        activeTimers.add(timer);
      }

      return res.status(200).json({ delivered: deliveredTargets.length });
    }
  );

  admin.get(
    "/panel-standin/state",
    needsPerm("panel-standin.read"),
    (_req, res) => {
      const cmdList = [];
      for (const list of commandNodes.values()) {
        for (const node of list) {
          cmdList.push(node._meta);
        }
      }
      const fbList = feedbackNodes.map((node) => node._meta);
      return res.status(200).json({
        panels,
        commandNodes: cmdList,
        feedbackNodes: fbList,
        manifests,
      });
    }
  );

  admin.delete(
    "/panel-standin/state",
    needsPerm("panel-standin.write"),
    (_req, res) => {
      panels = {};
      return res.status(204).end();
    }
  );

  admin.get(
    "/panel-standin/reload",
    needsPerm("panel-standin.read"),
    (_req, res) => {
      const count = loadManifests();
      return res.status(200).json({ manifests: count });
    }
  );

  admin.get(
    ["/panel-standin", "/panel-standin/"],
    needsPerm("panel-standin.read"),
    (req, res) => {
      const reqPath = req.path || (req.url || "").split("?")[0];
      if (!reqPath.endsWith("/")) {
        return res.redirect(302, "panel-standin/");
      }
      try {
        const html = fs.readFileSync(path.join(__dirname, "panel.html"), "utf8");
        return res.status(200).type("text/html").send(html);
      } catch (_err) {
        return res.status(404).type("text/plain").send("panel.html not found");
      }
    }
  );
}

// Initial manifest load on module load
loadManifests();

module.exports = function (RED) {
  activeRED = RED;

  function UiCommandNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    const tpId =
      config.tpId === undefined || config.tpId === null ? "" : String(config.tpId);
    const btnPath =
      config.path === undefined || config.path === null ? "" : String(config.path);
    const buttonType =
      config.buttonType === undefined ? "Button" : config.buttonType;
    const eventType =
      config.eventType === undefined ? "" : config.eventType;
    const minValue =
      config.minValue === undefined || config.minValue === null
        ? ""
        : String(config.minValue);
    const maxValue =
      config.maxValue === undefined || config.maxValue === null
        ? ""
        : String(config.maxValue);

    const isValidType = buttonType === "Button" || buttonType === "Slider";
    let closed = false;

    node._meta = {
      id: node.id,
      tpId,
      path: btnPath,
      buttonType,
      eventType,
      minValue,
      maxValue,
    };

    const key = cmdKey(tpId, btnPath);
    if (!commandNodes.has(key)) {
      commandNodes.set(key, []);
    }
    commandNodes.get(key).push(node);

    if (!isValidType) {
      node.warn(
        `Invalid buttonType "${buttonType}": the real node silently ignores this config`
      );
      node.status({
        fill: "red",
        shape: "ring",
        text: `invalid type: ${buttonType}`,
      });
    } else {
      node.status({
        fill: "yellow",
        shape: "ring",
        text: `stand-in ${tpId}/${btnPath}`,
      });
    }

    node._deliver = function ({ event, value } = {}) {
      if (closed || !isValidType) return false;

      let effectiveEvent;
      let outIndex = 0;

      if (buttonType === "Slider") {
        effectiveEvent =
          event === undefined || event === null || event === ""
            ? "Slide"
            : String(event);
      } else {
        effectiveEvent =
          event === undefined || event === null ? "" : String(event);
        if (eventType === "push_release") {
          if (effectiveEvent === "Push") {
            outIndex = 0;
          } else if (effectiveEvent === "Release") {
            outIndex = 1;
          } else {
            return false;
          }
        } else if (effectiveEvent !== "Push") {
          return false;
        }
      }

      const strValue = value === undefined ? "" : String(value);
      const originalData = {
        path: btnPath,
        event: effectiveEvent,
        type: buttonType,
        value: strValue,
      };
      const msg = {
        payload: JSON.stringify(originalData),
        topic: tpId,
        path: btnPath,
        buttonType,
        websocket: {
          tpID: tpId,
          tpidWssCount: 1,
          userInfo: {},
          originalData,
        },
        _standin: true,
      };

      if (buttonType === "Button" && eventType === "push_release") {
        node.send(outIndex === 0 ? [msg, null] : [null, msg]);
      } else {
        node.send(msg);
      }

      const statusText =
        strValue === "" ? effectiveEvent : `${effectiveEvent} ${strValue}`;
      node.status({ fill: "green", shape: "dot", text: statusText });
      return true;
    };

    node.on("close", () => {
      closed = true;
      const list = commandNodes.get(key);
      if (!list) return;
      const filtered = list.filter((n) => n !== node);
      if (filtered.length === 0) {
        commandNodes.delete(key);
      } else {
        commandNodes.set(key, filtered);
      }
    });
  }

  function UiFeedbackNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    const tpId =
      config.tpId === undefined || config.tpId === null ? "" : String(config.tpId);
    const btnPath =
      config.path === undefined || config.path === null ? "" : String(config.path);

    node._meta = { id: node.id, tpId, path: btnPath };
    feedbackNodes.push(node);

    let warnedScalar = false;

    node.on("input", (msg, _send, done) => {
      if (!panels[tpId]) {
        panels[tpId] = { lastPage: null, buttons: {} };
      }
      const panel = panels[tpId];
      const prev = panel.buttons[btnPath];
      let nextState;

      if (isPlainObject(msg.payload)) {
        nextState = {};
        for (const field of FEEDBACK_FIELDS) {
          if (
            Object.prototype.hasOwnProperty.call(msg.payload, field) &&
            msg.payload[field] !== undefined
          ) {
            nextState[field] = msg.payload[field];
          }
        }

        if (nextState.status !== undefined && nextState.status !== null) {
          const btnManifest =
            manifests[tpId] &&
            manifests[tpId].buttons &&
            manifests[tpId].buttons[btnPath];
          if (btnManifest && Array.isArray(btnManifest.statuses)) {
            const allowed = btnManifest.statuses.map(String);
            if (!allowed.includes(String(nextState.status))) {
              node.warn(
                `status ${nextState.status} is not one of this button's statuses [${allowed.join(",")}]; a real panel ignores it`
              );
              if (prev && Object.prototype.hasOwnProperty.call(prev, "status")) {
                nextState.status = prev.status;
              } else {
                delete nextState.status;
              }
            }
          }
        }

        if (
          nextState.page !== undefined &&
          nextState.page !== null &&
          nextState.page !== ""
        ) {
          panel.lastPage = nextState.page;
        }
      } else {
        const value = msg.value ?? msg.payload ?? "ON";
        nextState = { ...(prev || {}), value };
        if (!warnedScalar) {
          warnedScalar = true;
          node.warn(
            "payload is not an object: only `value` updates, button status/highlight will not change"
          );
        }
      }

      nextState.updatedAt = new Date().toISOString();
      panel.buttons[btnPath] = nextState;

      const statusText = [nextState.status, nextState.text1, nextState.value]
        .filter((v) => v !== undefined && v !== null && v !== "")
        .map(String)
        .join("|");
      node.status({ fill: "green", shape: "dot", text: statusText });

      if (typeof done === "function") done();
    });

    node.on("close", () => {
      feedbackNodes = feedbackNodes.filter((n) => n !== node);
    });
  }

  RED.nodes.registerType("ui command", UiCommandNode);
  RED.nodes.registerType("ui feedback", UiFeedbackNode);

  registerHttpApi(RED);
};

module.exports._test = {
  loadManifests,
  reset,
};
