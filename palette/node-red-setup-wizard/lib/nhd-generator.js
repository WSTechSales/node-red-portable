'use strict';

const CORE_GROUP_NAMES = new Set([
  'NHD Commands (by number)',
  'NHD Discovery (config get name)',
  'NHD Problems',
  'NHD Polling (re-sync)',
  'NHD-CTL-PROv2 Connection (${NHD_IP}:23)',
  'NHD Reply Parser -> global.nhd',
  'NHD State Changes (feedback out)',
]);

const NHD_TAB_LABEL = 'NHD-CTL-PROv2 Control';

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function stripGeneratedAndOldInjects(rawFlow) {
  const tab = rawFlow.find((n) => n.type === 'tab');
  if (!tab) throw new Error('Base NHD driver flow has no tab node');
  const tid = tab.id;

  const coreGroupIds = new Set(
    rawFlow
      .filter((n) => n.type === 'group' && n.z === tid && CORE_GROUP_NAMES.has(n.name))
      .map((n) => n.id)
  );
  const cmdGroup = rawFlow.find(
    (n) => n.type === 'group' && n.z === tid && n.name === 'NHD Commands (by number)'
  );
  if (!cmdGroup) throw new Error('Base NHD driver flow has no NHD Commands (by number) group');

  const dropIds = new Set();
  for (const n of rawFlow) {
    if (n.z !== tid) continue;
    if (n.type === 'group' && !coreGroupIds.has(n.id)) {
      dropIds.add(n.id);
    } else if (n.g && !coreGroupIds.has(n.g)) {
      dropIds.add(n.id);
    } else if (n.g === cmdGroup.id && (n.type === 'inject' || n.name === '-> NHD: Video source switch input')) {
      dropIds.add(n.id);
    }
  }

  const kept = [];
  for (const n of rawFlow) {
    if (dropIds.has(n.id)) continue;
    const c = deepClone(n);
    if (c.type === 'group' && Array.isArray(c.nodes)) {
      c.nodes = c.nodes.filter((m) => !dropIds.has(m));
    }
    kept.push(c);
  }
  return { flow: kept, tab: kept.find((n) => n.type === 'tab') };
}

function generateNhdDriver({ inputs = 2, outputs = 2, usb = 0, ip = null, debugRaw = null, baseFlow }) {
  const nIn = Number(inputs);
  const nOut = Number(outputs);
  const nUsb = Number(usb);
  if (!Number.isInteger(nIn) || nIn < 1 || nIn > 64) {
    throw new Error('inputs must be an integer between 1 and 64');
  }
  if (!Number.isInteger(nOut) || nOut < 1 || nOut > 64) {
    throw new Error('outputs must be an integer between 1 and 64');
  }
  if (!Number.isInteger(nUsb) || nUsb < 0 || nUsb > 32) {
    throw new Error('usb must be an integer between 0 and 32');
  }
  if (!Array.isArray(baseFlow)) {
    throw new Error('baseFlow must be an array of Node-RED flow nodes');
  }

  const { flow, tab } = stripGeneratedAndOldInjects(baseFlow);
  const tid = tab.id;

  const envUpdates = {
    NHD_INPUTS: String(nIn),
    NHD_OUTPUTS: String(nOut),
  };
  if (ip !== null && ip !== undefined && String(ip).trim() !== '') {
    envUpdates.NHD_IP = String(ip).trim();
  }
  if (debugRaw !== null && debugRaw !== undefined) {
    envUpdates.DEBUG_RAW = Boolean(debugRaw);
  }
  for (const e of tab.env || []) {
    if (Object.prototype.hasOwnProperty.call(envUpdates, e.name)) {
      e.value = envUpdates[e.name];
    }
  }

  const linkIn = {};
  for (const n of flow) {
    if (n.z === tid && n.type === 'link in') {
      linkIn[n.name] = n.id;
    }
  }

  const cmdGrp = flow.find((n) => n.type === 'group' && n.name === 'NHD Commands (by number)');
  const cmdMembers = flow.filter((n) => n.g === cmdGrp.id && typeof n.y === 'number');
  const cmdMinY = Math.min(...cmdMembers.map((n) => n.y));
  const cmdMaxY = Math.max(...cmdMembers.map((n) => n.y));
  cmdGrp.y = cmdMinY - 30;
  cmdGrp.h = cmdMaxY - cmdMinY + 80;

  const coreGroups = flow.filter((n) => n.type === 'group' && n.z === tid);
  const coreTop = Math.min(...coreGroups.map((g) => g.y));

  let genIdx = 1;
  const gid = () => `drv_nhd_gen_${String(genIdx++).padStart(4, '0')}`;
  const genNodes = [];

  function addGroup(name, comment, x, y, w, h, fill, stroke) {
    const grpid = gid();
    const cmtid = gid();
    const grp = {
      id: grpid,
      type: 'group',
      z: tid,
      name,
      style: { stroke, fill, 'fill-opacity': '0.5', label: true, color: '#000000' },
      nodes: [cmtid],
      x,
      y,
      w,
      h,
    };
    const cmt = {
      id: cmtid,
      type: 'comment',
      z: tid,
      g: grpid,
      name: comment,
      info: '',
      x: x + 220,
      y: y + 40,
      wires: [],
    };
    genNodes.push(grp, cmt);
    return grp;
  }

  function addLinkOut(grp, targetName, x, y) {
    const lid = gid();
    const node = {
      id: lid,
      type: 'link out',
      z: tid,
      g: grp.id,
      name: `-> ${targetName}`,
      mode: 'link',
      links: [linkIn[targetName]],
      x,
      y,
      wires: [],
    };
    grp.nodes.push(lid);
    genNodes.push(node);
    return lid;
  }

  function addInject(grp, name, props, x, y, targetId) {
    const iid = gid();
    const node = {
      id: iid,
      type: 'inject',
      z: tid,
      g: grp.id,
      name,
      props,
      repeat: '',
      crontab: '',
      once: false,
      onceDelay: 0.1,
      topic: '',
      x,
      y,
      wires: [[targetId]],
    };
    grp.nodes.push(iid);
    genNodes.push(node);
    return iid;
  }

  const allOutsJson = JSON.stringify(Array.from({ length: nOut }, (_, k) => k + 1));
  const leftX = 40;
  const colStep = 210;
  const rowStep = 50;
  const gap = 40;
  const topY = 20;

  // Row 1 Left: All-Media Routing
  const routeCols = nIn + 1;
  const routeRows = nOut + 1;
  const routeW = Math.max(620, 120 + routeCols * colStep + 110);
  const routeH = Math.max(210, 90 + (routeRows - 1) * rowStep + 50);
  const gRoute = addGroup(
    `NHD Routing (${nIn}x${nOut})`,
    `Route IN1..IN${nIn} (all streams) or clear OUT1..OUT${nOut}`,
    leftX,
    topY,
    routeW,
    routeH,
    '#d1e7dd',
    '#198754'
  );
  const loR = addLinkOut(gRoute, 'NHD: Route input → output', leftX + routeW - 50, topY + 100);
  const loC = addLinkOut(gRoute, 'NHD: Clear output', leftX + routeW - 50, topY + 160);
  for (let o = 1; o <= nOut; o++) {
    const y = topY + 90 + (o - 1) * rowStep;
    for (let i = 1; i <= nIn; i++) {
      addInject(
        gRoute,
        `Route IN${i} → OUT${o}`,
        [
          { p: 'input', v: String(i), vt: 'num' },
          { p: 'output', v: String(o), vt: 'num' },
        ],
        leftX + 110 + (i - 1) * colStep,
        y,
        loR
      );
    }
    addInject(
      gRoute,
      `Clear OUT${o}`,
      [{ p: 'output', v: String(o), vt: 'num' }],
      leftX + 110 + nIn * colStep,
      y,
      loC
    );
  }
  const yAll = topY + 90 + nOut * rowStep;
  for (let i = 1; i <= nIn; i++) {
    addInject(
      gRoute,
      `Route IN${i} → All`,
      [
        { p: 'input', v: String(i), vt: 'num' },
        { p: 'output', v: allOutsJson, vt: 'json' },
      ],
      leftX + 110 + (i - 1) * colStep,
      yAll,
      loR
    );
  }
  addInject(
    gRoute,
    'Clear All Outputs',
    [{ p: 'output', v: allOutsJson, vt: 'json' }],
    leftX + 110 + nIn * colStep,
    yAll,
    loC
  );

  // Row 1 Right: Audio Breakaway
  const audX = leftX + routeW + gap;
  const gAud = addGroup(
    `NHD Audio Breakaway (${nIn}x${nOut})`,
    `Route or clear audio stream independently on OUT1..OUT${nOut}`,
    audX,
    topY,
    routeW,
    routeH,
    '#cfe2ff',
    '#0d6efd'
  );
  const loAr = addLinkOut(gAud, 'NHD: Route input → output', audX + routeW - 50, topY + 100);
  const loAc = addLinkOut(gAud, 'NHD: Clear output', audX + routeW - 50, topY + 160);
  for (let o = 1; o <= nOut; o++) {
    const y = topY + 90 + (o - 1) * rowStep;
    for (let i = 1; i <= nIn; i++) {
      addInject(
        gAud,
        `Route Audio IN${i} → OUT${o}`,
        [
          { p: 'input', v: String(i), vt: 'num' },
          { p: 'output', v: String(o), vt: 'num' },
          { p: 'stream', v: 'audio', vt: 'str' },
        ],
        audX + 110 + (i - 1) * colStep,
        y,
        loAr
      );
    }
    addInject(
      gAud,
      `Clear Audio OUT${o}`,
      [
        { p: 'output', v: String(o), vt: 'num' },
        { p: 'stream', v: 'audio', vt: 'str' },
      ],
      audX + 110 + nIn * colStep,
      y,
      loAc
    );
  }
  addInject(
    gAud,
    'Clear Audio All',
    [
      { p: 'output', v: allOutsJson, vt: 'json' },
      { p: 'stream', v: 'audio', vt: 'str' },
    ],
    audX + 110 + nIn * colStep,
    yAll,
    loAc
  );

  // Row 2 Left: Display Power
  const row2Y = topY + routeH + gap;
  const pwrW = 1000;
  const pwrH = Math.max(270, 90 + nOut * rowStep + 50);
  const gPwr = addGroup(
    `NHD Display Power (OUT1..OUT${nOut})`,
    'Control HDMI sink power and CEC power per output or all outputs',
    leftX,
    row2Y,
    pwrW,
    pwrH,
    '#e2e3e5',
    '#6c757d'
  );
  const loSink = addLinkOut(gPwr, 'NHD: Sink power output', leftX + pwrW - 50, row2Y + 100);
  const loCecOn = addLinkOut(gPwr, 'NHD: Display on output', leftX + pwrW - 50, row2Y + 160);
  const loCecOff = addLinkOut(gPwr, 'NHD: Display standby output', leftX + pwrW - 50, row2Y + 220);
  for (let o = 1; o <= nOut; o++) {
    const y = row2Y + 90 + (o - 1) * rowStep;
    addInject(gPwr, `Sink power on OUT${o}`, [{ p: 'output', v: String(o), vt: 'num' }, { p: 'power', v: 'on', vt: 'str' }], leftX + 120, y, loSink);
    addInject(gPwr, `Sink power off OUT${o}`, [{ p: 'output', v: String(o), vt: 'num' }, { p: 'power', v: 'off', vt: 'str' }], leftX + 330, y, loSink);
    addInject(gPwr, `Display on OUT${o}`, [{ p: 'output', v: String(o), vt: 'num' }], leftX + 540, y, loCecOn);
    addInject(gPwr, `Display standby OUT${o}`, [{ p: 'output', v: String(o), vt: 'num' }], leftX + 750, y, loCecOff);
  }
  const yPwrAll = row2Y + 90 + nOut * rowStep;
  addInject(gPwr, 'Sink power on All', [{ p: 'output', v: allOutsJson, vt: 'json' }, { p: 'power', v: 'on', vt: 'str' }], leftX + 120, yPwrAll, loSink);
  addInject(gPwr, 'Sink power off All', [{ p: 'output', v: allOutsJson, vt: 'json' }, { p: 'power', v: 'off', vt: 'str' }], leftX + 330, yPwrAll, loSink);
  addInject(gPwr, 'Display on All', [{ p: 'output', v: allOutsJson, vt: 'json' }], leftX + 540, yPwrAll, loCecOn);
  addInject(gPwr, 'Display standby All', [{ p: 'output', v: allOutsJson, vt: 'json' }], leftX + 750, yPwrAll, loCecOff);

  // Row 2 Right: Analog Audio
  const volX = leftX + pwrW + gap;
  const volW = 960;
  const volH = Math.max(180, 90 + (nOut - 1) * rowStep + 50);
  const gVol = addGroup(
    `NHD Analog Audio (OUT1..OUT${nOut})`,
    'Step analog audio volume or mute/unmute each decoder',
    volX,
    row2Y,
    volW,
    volH,
    '#cfe2ff',
    '#0d6efd'
  );
  const loVol = addLinkOut(gVol, 'NHD: Analog volume output', volX + volW - 50, row2Y + 110);
  for (let o = 1; o <= nOut; o++) {
    const y = row2Y + 90 + (o - 1) * rowStep;
    addInject(gVol, `OUT${o} Analog Vol Up`, [{ p: 'output', v: String(o), vt: 'num' }, { p: 'action', v: 'up', vt: 'str' }], volX + 120, y, loVol);
    addInject(gVol, `OUT${o} Analog Vol Down`, [{ p: 'output', v: String(o), vt: 'num' }, { p: 'action', v: 'down', vt: 'str' }], volX + 320, y, loVol);
    addInject(gVol, `OUT${o} Analog Mute`, [{ p: 'output', v: String(o), vt: 'num' }, { p: 'action', v: 'mute', vt: 'str' }], volX + 520, y, loVol);
    addInject(gVol, `OUT${o} Analog Unmute`, [{ p: 'output', v: String(o), vt: 'num' }, { p: 'action', v: 'unmute', vt: 'str' }], volX + 720, y, loVol);
  }

  // Row 3 Left: TX Port Switch
  const row3Y = row2Y + Math.max(pwrH, volH) + gap;
  const txW = 560;
  const txH = Math.max(160, 90 + (nIn - 1) * rowStep + 50);
  const gTx = addGroup(
    `NHD TX Port Switch (IN1..IN${nIn})`,
    'Switch HDMI / USB-C input port on NHD-510-TX encoders',
    leftX,
    row3Y,
    txW,
    txH,
    '#fff3cd',
    '#ffc107'
  );
  const loVsw = addLinkOut(gTx, 'NHD: Video source switch input', leftX + txW - 50, row3Y + 100);
  for (let i = 1; i <= nIn; i++) {
    const y = row3Y + 90 + (i - 1) * rowStep;
    addInject(gTx, `IN${i} use HDMI`, [{ p: 'input', v: String(i), vt: 'num' }, { p: 'source', v: 'hdmi', vt: 'str' }], leftX + 120, y, loVsw);
    addInject(gTx, `IN${i} use USB-C`, [{ p: 'input', v: String(i), vt: 'num' }, { p: 'source', v: 'usb-c', vt: 'str' }], leftX + 330, y, loVsw);
  }

  // Row 3 Right: USB Routing (only when nUsb > 0)
  let row3H = txH;
  if (nUsb > 0) {
    const usbX = leftX + txW + gap;
    const usbW = Math.max(620, 120 + (nIn + 1) * colStep + 110);
    const usbH = Math.max(210, 90 + (nUsb - 1) * rowStep + 50);
    row3H = Math.max(row3H, usbH);
    const gUsb = addGroup(
      `NHD USB Routing (USB1..USB${nUsb})`,
      `Pair USB1..USB${nUsb} with IN1..IN${nIn} or clear USB route`,
      usbX,
      row3Y,
      usbW,
      usbH,
      '#d1e7dd',
      '#198754'
    );
    const loUr = addLinkOut(gUsb, 'NHD: USB n → input', usbX + usbW - 50, row3Y + 100);
    const loUc = addLinkOut(gUsb, 'NHD: Clear USB n', usbX + usbW - 50, row3Y + 160);
    for (let u = 1; u <= nUsb; u++) {
      const y = row3Y + 90 + (u - 1) * rowStep;
      for (let i = 1; i <= nIn; i++) {
        addInject(
          gUsb,
          `USB${u} → IN${i}`,
          [
            { p: 'usb', v: String(u), vt: 'num' },
            { p: 'input', v: String(i), vt: 'num' },
          ],
          usbX + 110 + (i - 1) * colStep,
          y,
          loUr
        );
      }
      addInject(
        gUsb,
        `Clear USB${u}`,
        [{ p: 'usb', v: String(u), vt: 'num' }],
        usbX + 110 + nIn * colStep,
        y,
        loUc
      );
    }
  }

  const desiredCoreTop = row3Y + row3H + gap;
  const deltaY = desiredCoreTop - coreTop;
  for (const n of flow) {
    if (n.z === tid && typeof n.y === 'number') {
      n.y += deltaY;
    }
  }

  return flow.concat(genNodes);
}

function mergeNhdTab(currentFlows, generatedFlow, { replaceAll = false } = {}) {
  if (replaceAll || !Array.isArray(currentFlows) || currentFlows.length === 0) {
    return {
      merged: deepClone(generatedFlow),
      preservedTabs: [],
      mode: 'replace',
    };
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

  return {
    merged: preserved.concat(deepClone(generatedFlow)),
    preservedTabs,
    mode: 'upsert',
  };
}

module.exports = {
  CORE_GROUP_NAMES,
  NHD_TAB_LABEL,
  generateNhdDriver,
  mergeNhdTab,
};
