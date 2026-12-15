'use strict';

const path = require('path');
const { createManager } = require('./lib/manager');

module.exports = function (RED) {
  let manager = null;
  let closing = false;
  let listenersRegistered = false;

  async function shutdown() {
    if (closing || !manager) return;
    closing = true;
    try {
      await manager.closeAll();
    } catch (err) {
      if (RED.log && typeof RED.log.warn === 'function') {
        RED.log.warn(`[device-sim] error closing simulators: ${err.message}`);
      }
    }
  }

  function triggerClose() {
    if (manager && !closing) {
      closing = true;
      manager.closeAll().catch((err) => {
        if (RED.log && typeof RED.log.warn === 'function') {
          RED.log.warn(`[device-sim] error closing simulators: ${err.message}`);
        }
      });
    }
  }

  function registerShutdownHooks() {
    if (listenersRegistered) return;
    listenersRegistered = true;

    process.once('SIGTERM', triggerClose);
    process.once('SIGINT', triggerClose);
    process.once('exit', triggerClose);
  }

  RED.plugins.registerPlugin('device-sim', {
    type: 'device-sim',
    onadd() {
      const userDir = (RED.settings && RED.settings.userDir) || '/data';
      const dataDir = path.join(userDir, 'sims');
      const userProfileDir = process.env.DEVICE_SIM_PROFILE_DIR || path.join(dataDir, 'profiles');
      const profileDirs = [path.join(__dirname, 'profiles'), userProfileDir];

      const log = {
        info: (msg) => {
          if (RED.log && typeof RED.log.info === 'function') {
            RED.log.info(`[device-sim] ${msg}`);
          }
        },
        warn: (msg) => {
          if (RED.log && typeof RED.log.warn === 'function') {
            RED.log.warn(`[device-sim] ${msg}`);
          }
        },
      };

      closing = false;
      manager = createManager({ profileDirs, dataDir, log });

      const needsPerm = (RED.auth && typeof RED.auth.needsPermission === 'function')
        ? RED.auth.needsPermission.bind(RED.auth)
        : null;

      if (RED.httpAdmin) {
        manager.routes(RED.httpAdmin, needsPerm);
      }

      registerShutdownHooks();

      manager.restore().catch((err) => {
        log.warn(`restore failed: ${err.message}`);
      });
    },
    onremove() {
      return shutdown();
    },
  });
};
