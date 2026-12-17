'use strict';

const NHD_TAB_LABEL = 'NHD-CTL-PROv2 Control';

const deepClone = (obj) => JSON.parse(JSON.stringify(obj));

// Returns the stored driver with only the NHD tab's env vars changed.
function applyNhdEnv(baseFlow, { inputs, outputs, ip, debugRaw }) {
  if (!Array.isArray(baseFlow)) throw new Error('baseFlow must be an array of Node-RED flow nodes');
  const check = (name, v, min, max) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new Error(`${name} must be an integer between ${min} and ${max}`);
    }
    return String(n);
  };
  const updates = {
    NHD_INPUTS: check('inputs', inputs, 1, 64),
    NHD_OUTPUTS: check('outputs', outputs, 1, 64),
  };
  if (ip != null && String(ip).trim() !== '') updates.NHD_IP = String(ip).trim();
  if (debugRaw != null) updates.DEBUG_RAW = String(Boolean(debugRaw));

  const flow = deepClone(baseFlow);
  const tab = flow.find((n) => n.type === 'tab');
  if (!tab) throw new Error('Base NHD driver flow has no tab node');
  for (const e of tab.env || []) {
    if (e.name in updates) e.value = updates[e.name];
  }
  return flow;
}

function mergeNhdTab(currentFlows, generatedFlow, { replaceAll = false } = {}) {
  if (replaceAll || !Array.isArray(currentFlows) || currentFlows.length === 0) {
    return { merged: deepClone(generatedFlow), preservedTabs: [], mode: 'replace' };
  }

  const genSubflowIds = new Set(
    generatedFlow.filter((n) => n.type === 'subflow').map((n) => n.id)
  );
  const existingNhdTabIds = new Set(
    currentFlows
      .filter((n) => n.type === 'tab' && (n.label === NHD_TAB_LABEL || n.id === 'drv_nhd_tab'))
      .map((n) => n.id)
  );

  // Preserve all non-NHD tabs, non-NHD nodes, and non-colliding subflows
  const preserved = currentFlows.filter((n) => {
    if (existingNhdTabIds.has(n.id) || existingNhdTabIds.has(n.z)) return false;
    if (genSubflowIds.has(n.id) || genSubflowIds.has(n.z)) return false;
    return true;
  });

  const preservedTabs = preserved
    .filter((n) => n.type === 'tab')
    .map((n) => n.label || n.name || n.id);

  return { merged: preserved.concat(deepClone(generatedFlow)), preservedTabs, mode: 'upsert' };
}

module.exports = { NHD_TAB_LABEL, applyNhdEnv, mergeNhdTab };
