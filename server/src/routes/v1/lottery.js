'use strict';

/**
 * routes/v1/lottery.js —— 签约抽奖激励路由（挂载于 /v1/lottery/*）
 * 由 routes/v1/index.js 调用 register(v1) 完成注册。
 */

const { requireRole } = require('../../middleware/auth');
const { requireStepUp } = require('../../security/stepup');
const ctrl = require('../../controllers/lottery');

const READ_ROLES = ['super_admin', 'ops', 'director', 'finance_view'];
const OPS_ROLES = ['super_admin', 'ops'];

module.exports = function register(v1) {
  // ---- 前台（匿名：单号 + 手机号双因子校验）----
  v1.get('/lottery/rule', ctrl.rule);
  // 开放状态（公开）：手动开关/自动开放日判定结果，前端据此决定能否转动转盘
  v1.get('/lottery/open-state', ctrl.openState);
  v1.post('/lottery/check', ctrl.check);
  // 签约单模糊查询（手机号二次因子，仅返回本人订单的脱敏候选）
  v1.post('/lottery/suggest', ctrl.suggest);
  v1.post('/lottery/draw/start', ctrl.startDraw);
  v1.post('/lottery/draw/complete', ctrl.completeDraw);
  // 旧客户端兼容入口：必须携带 start 返回的流程凭证，不能绕过动画直接落奖。
  v1.post('/lottery/draw', ctrl.draw);

  // ---- 后台：概览与账户 ----
  v1.get('/lottery/summary', requireRole(READ_ROLES), ctrl.summary);
  v1.get('/lottery/accounts', requireRole(READ_ROLES), ctrl.accounts);
  v1.get('/lottery/accounts/:id', requireRole(READ_ROLES), ctrl.accountDetail);
  v1.get('/lottery/draw-attempts', requireRole(READ_ROLES), ctrl.drawAttempts);

  // ---- 后台：人工处置 ----
  v1.post('/lottery/accounts/:id/settle', requireRole(OPS_ROLES), ctrl.settle);
  v1.post('/lottery/accounts/:id/void', requireRole(['super_admin']), ctrl.voidAccount);
  v1.post(
    '/lottery/payouts/:id/mark-paid',
    requireRole(['super_admin', 'ops', 'finance_admin', 'finance_cashier']),
    requireStepUp('lottery.payout.paid'),
    ctrl.markPaid
  );
  v1.post('/lottery/payouts/:id/retry', requireRole(OPS_ROLES), ctrl.retryPayout);

  // ---- 后台：规则配置（仅超管，改动即新增版本）----
  v1.get('/lottery/config', requireRole(READ_ROLES), ctrl.getConfig);
  v1.put('/lottery/config', requireRole(['super_admin']), requireStepUp('lottery.config.update'), ctrl.putConfig);

  // ---- 后台：对账 / 校验 / 任务状态 ----
  v1.post('/lottery/reconcile', requireRole(OPS_ROLES), ctrl.reconcile);
  // 抽奖流程终态专项对账：清理"钱已发但流程仍 spinning"的中间态
  v1.post('/lottery/attempts/reconcile', requireRole(OPS_ROLES), ctrl.reconcileAttempts);
  v1.get('/lottery/integrity', requireRole(READ_ROLES), ctrl.integrity);
  v1.get('/lottery/worker', requireRole(READ_ROLES), ctrl.workerStatus);
  // ---- 后台：抽奖开放控制（手动开关 / 手动开放） ----
  v1.get('/lottery/open-control', requireRole(READ_ROLES), ctrl.openControlGet);
  v1.post('/lottery/open-control', requireRole(OPS_ROLES), ctrl.openControlSet);
};
