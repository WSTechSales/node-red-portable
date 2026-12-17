'use strict';

const fs = require('fs');
const path = require('path');
const { generateNhdDriver, mergeNhdTab } = require('./lib/nhd-generator');
const { probeNhdController } = require('./lib/nhd-probe');

function loadBaseFlow(basePath) {
  const raw = fs.readFileSync(basePath, 'utf8');
  return JSON.parse(raw);
}

function extractCurrentFlows(res) {
  if (Array.isArray(res)) return res;
  if (res && Array.isArray(res.flows)) return res.flows;
  return [];
}

function summarizeFlow(flow, { inputs, outputs, usb, ip, debugRaw }) {
  const groups = flow.filter((n) => n.type === 'group').map((n) => n.name);
  return {
    inputs: Number(inputs),
    outputs: Number(outputs),
    usb: Number(usb),
    ip: ip || 'NHD-IP-NOT-SET',
    debugRaw: Boolean(debugRaw),
    nodeCount: flow.length,
    groupCount: groups.length,
    groups,
  };
}

module.exports = function (RED) {
  RED.plugins.registerPlugin('setup-wizard', {
    type: 'setup-wizard',
    onadd() {
      const app = RED.httpAdmin;
      if (!app) return;

      const basePath = process.env.SETUP_WIZARD_NHD_BASE || path.join(__dirname, 'templates', 'nhd-ctl.json');
      const uiPath = path.join(__dirname, 'ui', 'index.html');
      const needsPerm = (RED.auth && typeof RED.auth.needsPermission === 'function')
        ? RED.auth.needsPermission.bind(RED.auth)
        : () => (req, res, next) => next();

      app.get('/setup-wizard', (req, res) => {
        res.sendFile(uiPath);
      });

      app.post('/setup-wizard/api/probe', needsPerm('flows.read'), async (req, res) => {
        try {
          const { host, port } = req.body || {};
          const result = await probeNhdController(host, port || 23, 3500);
          res.json({ ok: true, ...result });
        } catch (err) {
          res.status(400).json({ ok: false, error: err.message });
        }
      });

      app.post('/setup-wizard/api/generate', needsPerm('flows.read'), (req, res) => {
        try {
          const { inputs, outputs, usb, ip, debugRaw } = req.body || {};
          const baseFlow = loadBaseFlow(basePath);
          const flow = generateNhdDriver({ inputs, outputs, usb, ip, debugRaw, baseFlow });
          res.json({
            ok: true,
            flow,
            stats: summarizeFlow(flow, { inputs, outputs, usb, ip, debugRaw }),
          });
        } catch (err) {
          res.status(400).json({ ok: false, error: err.message });
        }
      });

      async function adminFetch(req, urlPath, options = {}) {
        const port = (RED.settings && RED.settings.uiPort) || 1880;
        const headers = Object.assign({}, options.headers || {});
        if (req.headers && req.headers.authorization) {
          headers.authorization = req.headers.authorization;
        }
        const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
          method: options.method || 'GET',
          headers,
          body: options.body,
        });
        const text = await res.text();
        if (!res.ok) {
          throw new Error(`Admin API ${urlPath} failed (HTTP ${res.status}): ${text}`);
        }
        return text ? JSON.parse(text) : null;
      }

      app.post('/setup-wizard/api/deploy', needsPerm('flows.write'), async (req, res) => {
        try {
          const { inputs, outputs, usb, ip, debugRaw, replaceAll } = req.body || {};
          const baseFlow = loadBaseFlow(basePath);
          const generated = generateNhdDriver({ inputs, outputs, usb, ip, debugRaw, baseFlow });
          const current = extractCurrentFlows(await adminFetch(req, '/flows'));
          const { merged, preservedTabs, mode } = mergeNhdTab(current, generated, {
            replaceAll: Boolean(replaceAll),
          });
          await adminFetch(req, '/flows', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Node-RED-Deployment-Type': 'full',
            },
            body: JSON.stringify(merged),
          });
          res.json({
            ok: true,
            mode,
            preservedTabs,
            stats: summarizeFlow(generated, { inputs, outputs, usb, ip, debugRaw }),
          });
        } catch (err) {
          res.status(400).json({ ok: false, error: err.message });
        }
      });

      if (RED.log && typeof RED.log.info === 'function') {
        RED.log.info('[setup-wizard] mounted at /setup-wizard/');
      }
    },
  });
};
