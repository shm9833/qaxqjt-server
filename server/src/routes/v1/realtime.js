'use strict';

/**
 * 实时同步公开路由（无需登录）：
 *   GET /v1/realtime/version
 *   GET /v1/realtime/snapshot
 */
const realtimeCtrl = require('../../controllers/realtime');

module.exports = v1 => {
  v1.get('/realtime/version', realtimeCtrl.version);
  v1.get('/realtime/snapshot', realtimeCtrl.snapshot);
};
