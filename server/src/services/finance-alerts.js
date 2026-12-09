'use strict';

/**
 * src/services/finance-alerts.js
 * I-04：异常账务告警闭环
 *
 * 整改前的问题：所有异常只落在进程日志（console.warn / console.error），
 *   运维侧不可见、无阈值、无工单、无处置状态。
 *
 * 本服务提供完整闭环：
 *   产生 → 去重累积 → 通知（邮件）→ 认领(ack) → 处置(resolve) → 留痕
 *
 * 去重：fingerprint 唯一索引。同一问题重复命中只累加 occurrences 与 lastSeenAt，
 *   **不再重复推送**（2026-12-10 修复 D5：此前每轮巡检都重发一封 → 刷屏）；
 *   仅在「首次产生 / 已处置后复发 / 级别升级」时推送。
 *   已 resolved/ignored 的告警再次命中会重新打开（问题复发）。
 *
 * 通知：复用既有 smtp-sender（纯 Node，无第三方依赖），收件人取配置
 *   FINANCE_ALERT_EMAILS（settings 表，group=finance_alert，逗号分隔）。
 *   未配置 SMTP 或未配置收件人时**不抛错**，只标记未通知（告警本身必须落库成功）。
 */

const crypto = require('crypto');
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const { audit } = require('./audit-service');

const SEVERITY_ORDER = { info: 1, warning: 2, critical: 3 };

const ALERT_TYPES = {
  diff_mismatch: '账实差异',
  journal_missing: '复式分录缺失',
  journal_unbalanced: '复式分录不平',
  tax_duplicate: '税费重复计提',
  stale_draft: '草稿长期未复核',
  recon_diff: '银行对账差异',
  split_inconsistent: '分账不自洽',
  voucher_flow_orphan: '凭证资金流水孤儿',
  refund_ledger_failed: '退款红冲失败',
  settlement_overdue: '分账结算逾期',
  push_delivery_failed: '推送投递失败'
};

/** 生成告警编号 */
const _alertNo = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const p = n => String(n).padStart(2, '0');
  return (
    'FA' +
    d.getUTCFullYear() +
    p(d.getUTCMonth() + 1) +
    p(d.getUTCDate()) +
    p(d.getUTCHours()) +
    p(d.getUTCMinutes()) +
    nanoid(4).toUpperCase()
  );
};

/** 默认指纹：类型 + 业务对象 */
const defaultFingerprint = (type, bizType, bizId) =>
  crypto
    .createHash('sha1')
    .update([type || '', bizType || '', bizId || ''].join('|'))
    .digest('hex')
    .slice(0, 32);

/** 读取告警收件人配置（与 finance-push-queue 口径一致：settings 表 > .env > fallback） */
const getRecipients = async () => {
  try {
    const runtimeConfig = require('./runtime-config');
    const raw = String(runtimeConfig.getStr('FINANCE_ALERT_EMAILS') || '').trim();
    if (!raw) return [];
    return raw
      .split(/[,;]/)
      .map(s => s.trim())
      .filter(Boolean);
  } catch (e) {
    return [];
  }
};

/**
 * 产生/累积一条告警
 * @param {object} p { type, severity, title, detail, bizType, bizId, amount, fingerprint, notify }
 * @returns {Promise<{alert:object, created:boolean, notified:boolean}>}
 */
const raise = async p => {
  const type = String(p.type || 'unknown');
  const severity = SEVERITY_ORDER[p.severity] ? p.severity : 'warning';
  const fingerprint = p.fingerprint || defaultFingerprint(type, p.bizType, p.bizId);
  const title = String(p.title || ALERT_TYPES[type] || type);
  const detail = p.detail == null ? null : String(p.detail);
  const now = new Date();

  const existing = await prisma.finAlertV1.findUnique({ where: { fingerprint } });
  let alert;
  let created = false;
  let reopened = false;
  let escalated = false;

  if (existing) {
    // 已处置的告警复发 → 重新打开
    reopened = existing.status === 'resolved' || existing.status === 'ignored';
    const escalate = SEVERITY_ORDER[severity] > SEVERITY_ORDER[existing.severity];
    escalated = !!escalate;
    alert = await prisma.finAlertV1.update({
      where: { id: existing.id },
      data: {
        occurrences: existing.occurrences + 1,
        lastSeenAt: now,
        severity: escalate ? severity : existing.severity,
        title,
        detail,
        amount: p.amount == null ? existing.amount : p.amount,
        status: reopened ? 'open' : existing.status,
        notified: reopened ? false : existing.notified,
        notifiedAt: reopened ? null : existing.notifiedAt,
        ts: BigInt(nowMs())
      }
    });
  } else {
    created = true;
    alert = await prisma.finAlertV1.create({
      data: {
        id: idByCtx('falert', 12, nanoid),
        alertNo: _alertNo(),
        fingerprint,
        alertType: type,
        severity,
        title,
        detail,
        bizType: p.bizType || null,
        bizId: p.bizId || null,
        amount: p.amount == null ? null : Number(p.amount),
        status: 'open',
        occurrences: 1,
        firstSeenAt: now,
        lastSeenAt: now,
        notified: false,
        ts: BigInt(nowMs())
      }
    });
  }

  let notified = false;
  /**
   * 通知时机（2026-12-10 修复 D5）
   *
   * 缺陷：原实现只要 status==='open' 就通知 → 同一未处置告警每轮巡检
   *   都重发一封邮件（生产实测 stale_draft 告警 occurrences=18，即 18 次推送），
   *   收件人被刷屏，真正的新问题反而被淹没。
   *
   * 修复：仅在以下三种「值得打扰」的情形推送：
   *   ① 首次产生（created）
   *   ② 已处置后复发（reopened）—— 问题重现，必须提醒
   *   ③ 级别升级（escalated）—— 如 warning → critical
   * 其余情况只累加 occurrences / lastSeenAt，不打扰。
   */
  const shouldNotify = created || reopened || escalated;
  if (p.notify !== false && alert.status === 'open' && shouldNotify) {
    notified = await notify(alert);
  }
  return { alert, created, notified };
};

/**
 * 通知（邮件 + 企业微信双通道）
 *
 * 补建 G1/G3 后走 finance-push-queue：先落库 → 发送 → 回写，
 * 失败会记录并进入重试队列，不再静默丢失。
 * 告警落库始终是主路径，通知失败不抛出。
 */
const notify = async alert => {
  try {
    const queue = require('./finance-push-queue');
    const res = await queue.notifyAlert(alert);
    if (!res.notified && res.failures && res.failures.length) {
      console.error('[finance-alerts] notify failed:', res.failures.map(f => `${f.channel}:${f.error}`).join('; '));
    }
    return !!res.notified;
  } catch (e) {
    console.error('[finance-alerts] notify failed:', e && e.message);
    return false;
  }
};

/** 分页查询 */
const list = async (opts = {}) => {
  const where = {};
  if (opts.status) where.status = opts.status;
  if (opts.alertType) where.alertType = opts.alertType;
  if (opts.severity) where.severity = opts.severity;
  if (opts.openOnly) where.status = 'open';
  const take = Math.min(200, Math.max(1, Number(opts.pageSize) || 50));
  const skip = Math.max(0, (Number(opts.page) || 1) - 1) * take;
  const [rows, total] = await Promise.all([
    prisma.finAlertV1.findMany({
      where,
      skip,
      take,
      orderBy: [{ status: 'asc' }, { lastSeenAt: 'desc' }]
    }),
    prisma.finAlertV1.count({ where })
  ]);
  return { rows, total, page: Number(opts.page) || 1, pageSize: take };
};

/** 认领 */
const ack = async (id, ctx) => {
  const row = await prisma.finAlertV1.findUnique({ where: { id } });
  if (!row) return null;
  if (row.status !== 'open') return row;
  const updated = await prisma.finAlertV1.update({
    where: { id },
    data: {
      status: 'ack',
      ackBy: (ctx && ctx.state && ctx.state.user && ctx.state.user.sub) || 'system',
      ackAt: new Date(),
      ts: BigInt(nowMs())
    }
  });
  await audit({ ctx, module: 'finance', action: 'FIN_ALERT_ACK', targetId: id, detail: { alertNo: row.alertNo } });
  return updated;
};

/** 处置完成 */
const resolve = async (id, ctx, resolution) => {
  const row = await prisma.finAlertV1.findUnique({ where: { id } });
  if (!row) return null;
  const updated = await prisma.finAlertV1.update({
    where: { id },
    data: {
      status: 'resolved',
      resolvedBy: (ctx && ctx.state && ctx.state.user && ctx.state.user.sub) || 'system',
      resolvedAt: new Date(),
      resolution: resolution ? String(resolution).slice(0, 500) : null,
      ts: BigInt(nowMs())
    }
  });
  await audit({
    ctx,
    module: 'finance',
    action: 'FIN_ALERT_RESOLVE',
    targetId: id,
    detail: { alertNo: row.alertNo, resolution: resolution || '' }
  });
  return updated;
};

/** 忽略 */
const ignore = async (id, ctx, reason) => {
  const row = await prisma.finAlertV1.findUnique({ where: { id } });
  if (!row) return null;
  const updated = await prisma.finAlertV1.update({
    where: { id },
    data: {
      status: 'ignored',
      resolvedBy: (ctx && ctx.state && ctx.state.user && ctx.state.user.sub) || 'system',
      resolvedAt: new Date(),
      resolution: reason ? String(reason).slice(0, 500) : '忽略',
      ts: BigInt(nowMs())
    }
  });
  await audit({ ctx, module: 'finance', action: 'FIN_ALERT_IGNORE', targetId: id, detail: { alertNo: row.alertNo } });
  return updated;
};

/** 统计概览 */
const stats = async () => {
  const [open, critical, warning, total] = await Promise.all([
    prisma.finAlertV1.count({ where: { status: 'open' } }),
    prisma.finAlertV1.count({ where: { status: 'open', severity: 'critical' } }),
    prisma.finAlertV1.count({ where: { status: 'open', severity: 'warning' } }),
    prisma.finAlertV1.count()
  ]);
  return { open, critical, warning, total };
};

module.exports = {
  ALERT_TYPES,
  SEVERITY_ORDER,
  raise,
  notify,
  list,
  ack,
  resolve,
  ignore,
  stats,
  getRecipients,
  defaultFingerprint
};
