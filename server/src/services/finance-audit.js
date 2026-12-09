'use strict';

/**
 * src/services/finance-audit.js
 * I-04：账实差异定时巡检（把核查脚本产品化）
 *
 * 整改前：账实差异巡检只存在于人工核查脚本里（一次性、不可追溯）。
 * 整改后：定时跑校验规则库 → 命中问题产生/累积告警 → 邮件推送 → 后台可认领处置。
 *
 * 自愈：上一轮存在、本轮不再命中的规则型告警，自动置为 resolved（记录"巡检已恢复"），
 *   避免告警堆积成噪声。人工产生的告警类型（不在规则映射内）不参与自愈。
 */

const prisma = require('../utils/prisma');
const validation = require('./finance-validation');
const alerts = require('./finance-alerts');

/** 规则码 → 告警类型（用于自愈匹配） */
const RULE_TO_ALERT_TYPE = {
  R1: 'diff_mismatch',
  R2: 'journal_missing',
  R3: 'journal_unbalanced',
  R4: 'tax_duplicate',
  R5: 'stale_draft',
  R6: 'recon_diff',
  R7: 'split_inconsistent',
  R8: 'voucher_flow_orphan'
};

const AUTO_HEAL_TYPES = new Set(Object.values(RULE_TO_ALERT_TYPE));

/**
 * 执行一次巡检
 * @param {object} [opts] { only:[ruleCode], dryRun:bool, notify:bool }
 * @returns {Promise<{ranAt:string, checked:number, raised:number, resolved:number, issues:Array, summary:object}>}
 */
const runAudit = async (opts = {}) => {
  const dryRun = !!opts.dryRun;
  const notify = opts.notify !== false;

  const result = await validation.runAll({ only: opts.only });
  const raised = [];
  let raisedCount = 0;

  for (const issue of result.issues) {
    const type = RULE_TO_ALERT_TYPE[issue.code] || 'diff_mismatch';
    if (dryRun) {
      raised.push({ type, fingerprint: issue.fingerprint, title: issue.title });
      continue;
    }
    const r = await alerts.raise({
      type,
      severity: issue.severity,
      title: issue.title,
      detail: issue.detail,
      bizType: issue.bizType,
      bizId: issue.bizId,
      amount: issue.amount,
      fingerprint: issue.fingerprint,
      notify
    });
    raised.push({ type, fingerprint: issue.fingerprint, created: r.created, notified: r.notified });
    if (r.created) raisedCount++;
  }

  // 自愈：本轮未命中的规则型告警自动关闭
  let resolvedCount = 0;
  if (!dryRun) {
    const live = new Set(result.issues.map(i => i.fingerprint));
    const candidates = await prisma.finAlertV1.findMany({
      where: { status: { in: ['open', 'ack'] }, alertType: { in: Array.from(AUTO_HEAL_TYPES) } },
      select: { id: true, alertNo: true, fingerprint: true, alertType: true }
    });
    for (const a of candidates) {
      if (live.has(a.fingerprint)) continue;
      await prisma.finAlertV1.update({
        where: { id: a.id },
        data: {
          status: 'resolved',
          resolvedBy: 'auto-audit',
          resolvedAt: new Date(),
          resolution: '巡检未再命中，问题已恢复'
        }
      });
      resolvedCount++;
    }
  }

  return {
    ranAt: result.ranAt,
    checked: result.issues.length,
    raised: raisedCount,
    resolved: resolvedCount,
    rules: result.rules,
    issues: result.issues,
    raisedList: raised,
    summary: result.summary
  };
};

module.exports = { runAudit, RULE_TO_ALERT_TYPE };
