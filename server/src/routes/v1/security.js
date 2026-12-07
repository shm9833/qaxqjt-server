'use strict';

/**
 * routes/v1/security.js —— 安全与风控路由（挂载于 /v1/security/*）
 * 由 routes/v1/index.js 调用 register(v1) 完成注册。
 *
 * 权限设计：
 *   - 匿名：握手、设备上报、村庙查询（供预约页联动）
 *   - READ_ROLES：设备/冲突/事件/配置读取
 *   - OPS_ROLES：设备解封、冲突裁定、冲突检测
 *   - super_admin：风控配置变更（改动即新增版本）
 */

const { requireRole } = require('../../middleware/auth');
const ctrl = require('../../controllers/security');

const READ_ROLES = ['super_admin', 'ops', 'director', 'finance_view'];
const OPS_ROLES = ['super_admin', 'ops'];

module.exports = function register(v1) {
  // ---- 匿名：签名握手 / 设备指纹 / 村庙联动 ----
  v1.post('/security/handshake', ctrl.handshake);
  v1.post('/security/device/register', ctrl.deviceRegister);
  v1.get('/security/village/lookup', ctrl.villageLookup);
  v1.get('/security/village/suggest', ctrl.villageSuggest);
  v1.post('/security/village/validate', ctrl.villageValidate);

  // ---- 登录用户：二次验证 ----
  v1.post('/security/stepup/issue', ctrl.stepupIssue);
  v1.post('/security/stepup/verify', ctrl.stepupVerify);

  // ---- 后台：设备指纹 ----
  v1.get('/security/devices', requireRole(READ_ROLES), ctrl.devices);
  v1.get('/security/devices/:fingerprint', requireRole(READ_ROLES), ctrl.deviceDetail);
  v1.post('/security/devices/:fingerprint/unblock', requireRole(OPS_ROLES), ctrl.deviceUnblock);

  // ---- 后台：刷奖冲突 ----
  v1.get('/security/conflicts', requireRole(READ_ROLES), ctrl.conflicts);
  v1.get('/security/conflicts/summary', requireRole(READ_ROLES), ctrl.conflictSummary);
  v1.get('/security/conflicts/:id', requireRole(READ_ROLES), ctrl.conflictDetail);
  v1.post('/security/conflicts/:id/resolve', requireRole(OPS_ROLES), ctrl.resolveConflict);
  v1.post('/security/accounts/:accountId/detect', requireRole(OPS_ROLES), ctrl.detectConflict);

  // ---- 后台：村庙绑定 ----
  v1.get('/security/villages', requireRole(READ_ROLES), ctrl.villages);
  v1.get('/security/villages/stats', requireRole(READ_ROLES), ctrl.villageStats);
  v1.post('/security/villages', requireRole(OPS_ROLES), ctrl.villageCreate);
  v1.put('/security/villages/:id', requireRole(OPS_ROLES), ctrl.villageUpdate);
  v1.post('/security/villages/import', requireRole(['super_admin']), ctrl.villageImport);

  // ---- 后台：安全事件 / 入侵响应 ----
  v1.get('/security/events', requireRole(READ_ROLES), ctrl.events);
  v1.get('/security/summary', requireRole(READ_ROLES), ctrl.securitySummary);
  v1.get('/security/blacklist', requireRole(READ_ROLES), ctrl.blockedIps);
  v1.post('/security/blacklist/unblock', requireRole(OPS_ROLES), ctrl.unblockIpHandler);

  // ---- 后台：风控配置 / 地理试算 ----
  v1.get('/security/risk-config', requireRole(READ_ROLES), ctrl.getRiskConfig);
  v1.put('/security/risk-config', requireRole(['super_admin']), ctrl.putRiskConfig);
  v1.post('/security/geo/evaluate', requireRole(READ_ROLES), ctrl.geoEvaluate);
};
