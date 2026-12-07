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
  v1.post('/lottery/check', ctrl.check);
  v1.post('/lottery/draw', ctrl.draw);

  // ---- 后台：概览与账户 ----
  v1.get('/lottery/summary', requireRole(READ_ROLES), ctrl.summary);
  v1.get('/lottery/accounts', requireRole(READ_ROLES), ctrl.accounts);
  v1.get('/lottery/accounts/:id', requireRole(READ_ROLES), ctrl.accountDetail);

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
  v1.get('/lottery/integrity', requireRole(READ_ROLES), ctrl.integrity);
  v1.get('/lottery/worker', requireRole(READ_ROLES), ctrl.workerStatus);
};
