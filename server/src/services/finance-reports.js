'use strict';

/**
 * src/services/finance-reports.js
 * I-07 / I-08 / 5.3：报表定期生成 + 导出 + 推送 + 校验规则库
 *
 * 整改前的问题（核查报告 §4）：
 *   - 无任何定时生成：所有报表都是"请求时实时计算"
 *   - 输出仅 JSON，无导出：前端 finance.js 注释明写"无真实导出实现"，导出按钮是死按钮
 *   - 推送路径完全缺失：SMTP 仅用于忘记密码，财务/报表零推送
 *   - 取数硬截断：ticket financeSummary 取 take:5000，明细只回传 200 条
 *   - 无落库快照 → 无法追溯、无法复算、无法证明"某月报表是多少"
 *
 * 本模块补齐：
 *   ① 报表生成（SQL 侧聚合，替代 take 截断）
 *   ② 快照落库（fin_report_snapshots_v1，含 checksum 与校验结果，可追溯可复算）
 *   ③ 导出（CSV 带 UTF-8 BOM，Excel 双击直开；JSON；HTML 可打印转 PDF）
 *   ④ 推送（复用 smtp-sender，按订阅表 fan-out）
 *   ⑤ 校验（每份报表附带 finance-validation 的规则命中结果）
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const logger = require('../utils/logger');
const validation = require('./finance-validation');
const categorySvc = require('./finance-category');
const notifier = require('./finance-notifier');
const queue = require('./finance-push-queue');

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const REPORT_KEYS = {
  finance_summary: '财务收支月度汇总',
  trial_balance: '试算平衡表',
  receivables: '应收台账',
  settlement: '分账结算汇总',
  book_diff: '账实差异巡检'
};

/** 上周月 */
const _lastMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1);
};

/** 取上月末 / 上季末的毫秒时间戳（东八区口径，与既有 _stamp 一致） */
const _periodBounds = period => {
  const [y, m] = String(period).split('-').map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1) - 8 * 3600 * 1000);
  const to = new Date(Date.UTC(y, m, 1) - 8 * 3600 * 1000);
  return { from: from.getTime(), to: to.getTime() };
};

/**
 * 报表 1：财务收支月度汇总（SQL 侧聚合，按业务域拆分）
 */
const genFinanceSummary = async period => {
  const { from, to } = _periodBounds(period);
  const rows = await prisma.$queryRaw`
    SELECT
      strftime('%Y-%m', voucher_date/1000, 'unixepoch', '+8 hours') AS period,
      SUM(CASE WHEN status <> 'draft' THEN credit_amount ELSE 0 END) AS confirmed_income,
      SUM(CASE WHEN status <> 'draft' THEN debit_amount ELSE 0 END) AS confirmed_expense,
      SUM(CASE WHEN status = 'draft' THEN credit_amount ELSE 0 END) AS draft_income,
      SUM(CASE WHEN status = 'draft' THEN debit_amount ELSE 0 END) AS draft_expense,
      COUNT(*) AS voucher_count,
      SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS draft_count,
      SUM(CASE WHEN category_code = 'ticket_income' THEN credit_amount ELSE 0 END) AS ticket_income,
      SUM(CASE WHEN category_code = 'booking_income' THEN credit_amount ELSE 0 END) AS booking_income,
      SUM(CASE WHEN biz_domain = 'ticket' THEN credit_amount ELSE 0 END) AS ticket_domain_income,
      SUM(CASE WHEN biz_domain = 'booking_service' THEN credit_amount ELSE 0 END) AS booking_domain_income
    FROM fin_ledger_v1
    WHERE voucher_date >= ${from} AND voucher_date < ${to} AND status <> 'void'
    GROUP BY period
  `;
  const list = rows.map(r => ({
    period: r.period,
    confirmedIncome: round2(Number(r.confirmed_income || 0)),
    confirmedExpense: round2(Number(r.confirmed_expense || 0)),
    draftIncome: round2(Number(r.draft_income || 0)),
    draftExpense: round2(Number(r.draft_expense || 0)),
    netProfit: round2(Number(r.confirmed_income || 0) - Number(r.confirmed_expense || 0)),
    voucherCount: Number(r.voucher_count || 0),
    draftCount: Number(r.draft_count || 0),
    ticketIncome: round2(Number(r.ticket_income || 0)),
    bookingIncome: round2(Number(r.booking_income || 0)),
    ticketDomainIncome: round2(Number(r.ticket_domain_income || 0)),
    bookingDomainIncome: round2(Number(r.booking_domain_income || 0))
  }));
  return {
    columns: [
      ['period', '期间'],
      ['confirmedIncome', '确认收入'],
      ['confirmedExpense', '确认支出'],
      ['netProfit', '净利'],
      ['draftIncome', '草稿收入'],
      ['draftExpense', '草稿支出'],
      ['voucherCount', '凭证数'],
      ['draftCount', '草稿数'],
      ['ticketIncome', '票务收入(600102)'],
      ['bookingIncome', '演出服务收入(600101)'],
      ['ticketDomainIncome', '票务业务域收入'],
      ['bookingDomainIncome', '演出服务业务域收入']
    ],
    rows: list
  };
};

/** 报表 2：试算平衡表 */
const genTrialBalance = async period => {
  const { from, to } = _periodBounds(period);
  const rows = await prisma.$queryRaw`
    SELECT
      account_code AS accountCode,
      account_name AS accountName,
      SUM(debit_amount) AS debit,
      SUM(credit_amount) AS credit
    FROM fin_journal_lines_v1
    WHERE created_at >= ${from} AND created_at < ${to}
    GROUP BY account_code, account_name
    ORDER BY account_code
  `;
  const list = rows.map(r => ({
    accountCode: r.accountCode,
    accountName: r.accountName,
    debit: round2(Number(r.debit || 0)),
    credit: round2(Number(r.credit || 0)),
    balance: round2(Number(r.debit || 0) - Number(r.credit || 0))
  }));
  const totalDebit = round2(list.reduce((s, r) => s + r.debit, 0));
  const totalCredit = round2(list.reduce((s, r) => s + r.credit, 0));
  return {
    columns: [
      ['accountCode', '科目编码'],
      ['accountName', '科目名称'],
      ['debit', '借方发生额'],
      ['credit', '贷方发生额'],
      ['balance', '余额']
    ],
    rows: list,
    metrics: {
      totalDebit,
      totalCredit,
      balanced: Math.abs(totalDebit - totalCredit) <= 0.01,
      empty: list.length === 0,
      note: list.length === 0 ? '本期无复式分录，试算平衡结果为假性平衡（不构成校验通过）' : ''
    }
  };
};

/** 报表 3：应收台账 */
const genReceivables = async period => {
  const rows = await prisma.order.findMany({
    where: { status: { notIn: ['cancelled', 'refunded', 'draft'] } },
    select: {
      orderNo: true,
      customerName: true,
      status: true,
      finalAmount: true,
      paidAmount: true,
      performanceStartDate: true,
      performanceEndDate: true
    },
    orderBy: { orderDate: 'desc' }
  });
  const list = [];
  for (const o of rows) {
    const unpaid = round2(Number(o.finalAmount || 0) - Number(o.paidAmount || 0));
    if (unpaid <= 0.005) continue;
    list.push({
      orderNo: o.orderNo,
      customerName: o.customerName,
      status: o.status,
      finalAmount: round2(Number(o.finalAmount || 0)),
      paidAmount: round2(Number(o.paidAmount || 0)),
      unpaid,
      performanceStartDate: o.performanceStartDate,
      performanceEndDate: o.performanceEndDate
    });
  }
  return {
    columns: [
      ['orderNo', '订单号'],
      ['customerName', '客户'],
      ['status', '状态'],
      ['finalAmount', '应收'],
      ['paidAmount', '已收'],
      ['unpaid', '未收'],
      ['performanceStartDate', '演出开始'],
      ['performanceEndDate', '演出结束']
    ],
    rows: list,
    metrics: { totalUnpaid: round2(list.reduce((s, r) => s + r.unpaid, 0)), count: list.length }
  };
};

/** 报表 4：分账结算汇总 */
const genSettlement = async period => {
  const rows = await prisma.finSettlementV1.findMany({
    where: { period },
    select: {
      settlementNo: true,
      bizDomain: true,
      status: true,
      grossAmount: true,
      feeAmount: true,
      splitAmount: true,
      netAmount: true,
      payeeName: true,
      paidAt: true
    },
    orderBy: { createdAt: 'desc' }
  });
  const list = rows.map(r => ({
    settlementNo: r.settlementNo,
    bizDomain: r.bizDomain,
    status: r.status,
    grossAmount: round2(Number(r.grossAmount || 0)),
    feeAmount: round2(Number(r.feeAmount || 0)),
    splitAmount: round2(Number(r.splitAmount || 0)),
    netAmount: round2(Number(r.netAmount || 0)),
    payeeName: r.payeeName,
    paidAt: r.paidAt
  }));
  return {
    columns: [
      ['settlementNo', '结算单号'],
      ['bizDomain', '业务域'],
      ['status', '状态'],
      ['grossAmount', '票款总额'],
      ['feeAmount', '手续费'],
      ['splitAmount', '剧院分成'],
      ['netAmount', '平台留存'],
      ['payeeName', '收款方'],
      ['paidAt', '付款时间']
    ],
    rows: list,
    metrics: {
      count: list.length,
      gross: round2(list.reduce((s, r) => s + r.grossAmount, 0)),
      split: round2(list.reduce((s, r) => s + r.splitAmount, 0)),
      unpaid: round2(list.filter(r => r.status !== 'paid').reduce((s, r) => s + r.splitAmount - r.feeAmount, 0))
    }
  };
};

/** 报表 5：账实差异巡检 */
const genBookDiff = async period => {
  const result = await validation.runAll();
  const list = result.issues.map(i => ({
    code: i.code,
    severity: i.severity,
    title: i.title,
    detail: i.detail,
    bizType: i.bizType,
    bizId: i.bizId,
    amount: i.amount
  }));
  return {
    columns: [
      ['code', '规则'],
      ['severity', '级别'],
      ['title', '问题'],
      ['detail', '详情'],
      ['bizType', '对象类型'],
      ['bizId', '对象ID'],
      ['amount', '差异金额']
    ],
    rows: list,
    metrics: result.summary,
    rules: result.rules
  };
};

const GENERATORS = {
  finance_summary: genFinanceSummary,
  trial_balance: genTrialBalance,
  receivables: genReceivables,
  settlement: genSettlement,
  book_diff: genBookDiff
};

/** 生成报表数据（不含落库） */
const build = async (reportKey, period) => {
  const gen = GENERATORS[reportKey];
  if (!gen) throw new Error(`未知报表：${reportKey}`);
  const p = period || _lastMonth();
  const data = await gen(p);
  const checksum = crypto
    .createHash('sha256')
    .update(JSON.stringify(data.rows || []))
    .digest('hex');
  return { reportKey, period: p, title: REPORT_KEYS[reportKey], checksum, ...data };
};

/** CSV 导出（UTF-8 BOM，Excel 双击直开） */
const toCsv = data => {
  const esc = v => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const head = (data.columns || []).map(c => esc(c[1])).join(',');
  const body = (data.rows || []).map(r => (data.columns || []).map(c => esc(r[c[0]])).join(',')).join('\n');
  return '\uFEFF' + head + '\n' + body;
};

/** HTML 导出（浏览器可直接打印为 PDF） */
const toHtml = data => {
  const esc = v =>
    String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const head = (data.columns || []).map(c => `<th>${esc(c[1])}</th>`).join('');
  const body = (data.rows || [])
    .map(r => `<tr>${(data.columns || []).map(c => `<td>${esc(r[c[0]])}</td>`).join('')}</tr>`)
    .join('\n');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(data.title)}</title>
<style>body{font-family:"Microsoft YaHei",sans-serif;padding:24px}h1{font-size:20px}table{border-collapse:collapse;width:100%;font-size:13px}
th,td{border:1px solid #d9d9d9;padding:6px 8px;text-align:left}th{background:#f5f5f5}</style></head>
<body><h1>${esc(data.title)}（${esc(data.period)}）</h1>
<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
<p>生成时间：${new Date().toLocaleString('zh-CN')}　记录数：${(data.rows || []).length}</p></body></html>`;
};

/** 落库快照 */
const saveSnapshot = async (reportKey, period, opts = {}) => {
  const data = await build(reportKey, period);
  const payloadJson = JSON.stringify({ columns: data.columns, rows: data.rows, metrics: data.metrics || {} });
  const row = await prisma.finReportSnapshotV1.upsert({
    where: {
      reportKey_periodType_period: {
        reportKey,
        periodType: opts.periodType || 'month',
        period: data.period
      }
    },
    create: {
      id: idByCtx('frep', 12, nanoid),
      reportKey,
      periodType: opts.periodType || 'month',
      period: data.period,
      title: data.title,
      payloadJson,
      rowCount: (data.rows || []).length,
      checksum: data.checksum,
      metricsJson: JSON.stringify({ metrics: data.metrics || {}, rules: data.rules || [] }),
      status: opts.status || 'draft',
      generatedBy: opts.actor || 'system',
      ts: BigInt(nowMs())
    },
    update: {
      title: data.title,
      payloadJson,
      rowCount: (data.rows || []).length,
      checksum: data.checksum,
      metricsJson: JSON.stringify({ metrics: data.metrics || {}, rules: data.rules || [] }),
      status: opts.status || 'draft',
      generatedBy: opts.actor || 'system',
      generatedAt: new Date(),
      ts: BigInt(nowMs())
    }
  });
  return { snapshot: row, data };
};

/** 订阅管理 */
const upsertSubscription = async p => {
  const key = {
    reportKey_channel_target: {
      reportKey: p.reportKey,
      channel: p.channel || 'email',
      target: String(p.target || '').trim()
    }
  };
  if (!key.reportKey_channel_target.target) throw new Error('target 必填');
  const row = await prisma.finReportSubscriptionV1.upsert({
    where: key,
    create: {
      id: idByCtx('fsub', 12, nanoid),
      reportKey: p.reportKey,
      channel: p.channel || 'email',
      target: key.reportKey_channel_target.target,
      roleFilter: p.roleFilter || null,
      enabled: p.enabled !== false,
      createdBy: p.actor || 'system',
      ts: BigInt(nowMs())
    },
    update: {
      roleFilter: p.roleFilter || null,
      enabled: p.enabled !== false,
      updatedAt: new Date(),
      ts: BigInt(nowMs())
    }
  });
  return row;
};

const listSubscriptions = async reportKey => {
  const where = reportKey ? { reportKey } : {};
  return prisma.finReportSubscriptionV1.findMany({ where, orderBy: { createdAt: 'desc' } });
};

/**
 * 构建报表推送内容（2026-12-10 抽出，供推送重试还原正文使用）
 *
 * 背景：重试时若无法重建正文，会发出「正文为空的邮件」却被记为 success（虚报送达），
 *   比不发更危险 —— 收件人以为收到了报表，实际是空信。
 *   故把内容构建收敛到单一函数，首次投递与重投共用，保证两者完全一致。
 *
 * @param {object} snap finReportSnapshotV1 行
 * @returns {{subject:string, text:string, data:object}}
 */
const buildReportContent = snap => {
  const payload = JSON.parse(snap.payloadJson || '{}');
  const data = { ...payload, title: snap.title, period: snap.period, rows: payload.rows || [] };
  const subject = `【财务报表】${snap.title}（${snap.period}）`;
  const text = [
    `${snap.title}`,
    `期间：${snap.period}`,
    `记录数：${snap.rowCount}`,
    `校验摘要：${String(snap.checksum || '').slice(0, 16)}`,
    '',
    '明细（CSV）：',
    toCsv(data).replace(/^\uFEFF/, '')
  ].join('\n');
  return { subject, text, data };
};

/**
 * 推送快照（按订阅 channel 真实分流：email / wecom）
 *
 * 补建 G4：原实现完全忽略 channel 字段，把所有 target 一律当邮箱发，
 *   导致 wecom 订阅会把 webhook 地址当邮箱发（必然失败且无提示）。
 *   现按 channel 分组投递；未知 channel 跳过并记录警告，绝不误投。
 *
 * @returns {Promise<{pushed:boolean, targets:string[], channels:string[], failures:object[], error?:string}>}
 */
const pushSnapshot = async (snapshotId, opts = {}) => {
  const snap = await prisma.finReportSnapshotV1.findUnique({ where: { id: snapshotId } });
  if (!snap) return { pushed: false, targets: [], channels: [], failures: [], error: '快照不存在' };
  const subs = await prisma.finReportSubscriptionV1.findMany({
    where: { reportKey: snap.reportKey, enabled: true }
  });
  if (!subs.length) return { pushed: false, targets: [], channels: [], failures: [], error: '无订阅者' };

  // 按 channel 分组（未知 channel 跳过并告警）
  const emailSubs = [];
  const wecomSubs = [];
  const feishuSubs = [];
  const unknownSubs = [];
  for (const s of subs) {
    const ch = String(s.channel || 'email').toLowerCase();
    if (ch === 'email') emailSubs.push(s);
    else if (ch === 'wecom') wecomSubs.push(s);
    else if (ch === 'feishu') feishuSubs.push(s);
    else unknownSubs.push(s);
  }
  if (unknownSubs.length) {
    logger.warn(
      { channels: unknownSubs.map(s => s.channel), targets: unknownSubs.map(s => s.target) },
      '[finance-reports] 存在未知订阅渠道，已跳过（未投递）'
    );
  }

  const failures = [];
  const okChannels = [];
  const pushedTargets = [];

  const { subject, text } = buildReportContent(snap);

  // ── 邮件通道 ──
  if (emailSubs.length) {
    const targets = emailSubs.map(s => s.target).filter(Boolean);
    if (targets.length) {
      const res = await queue.deliver({
        kind: 'report',
        channel: 'email',
        target: targets.join(','),
        subject,
        text,
        refId: snapshotId
      });
      if (res.ok) {
        okChannels.push('email');
        pushedTargets.push(...targets);
      } else {
        failures.push({ channel: 'email', error: res.error || res.code });
      }
    }
  }

  // ── 企业微信通道 ──
  if (wecomSubs.length) {
    for (const s of wecomSubs) {
      // wecom 订阅的 target 视为 webhook 地址；未填则用全局配置
      const webhook = String(s.target || '').trim() || notifier.wecomWebhookOf();
      if (!webhook) {
        failures.push({ channel: 'wecom', error: '企微 Webhook 未配置' });
        continue;
      }
      const res = await queue.deliver({
        kind: 'report',
        channel: 'wecom',
        target: webhook,
        subject,
        markdown: notifier.buildReportMarkdown(snap),
        refId: snapshotId
      });
      if (res.ok) {
        okChannels.push('wecom');
        pushedTargets.push(notifier.maskTarget(webhook));
      } else {
        failures.push({ channel: 'wecom', error: res.error || res.code });
      }
    }
  }

  // ── 飞书通道 ──
  if (feishuSubs.length) {
    for (const s of feishuSubs) {
      const webhook = String(s.target || '').trim() || notifier.feishuWebhookOf();
      if (!webhook) {
        failures.push({ channel: 'feishu', error: '飞书 Webhook 未配置' });
        continue;
      }
      const res = await queue.deliver({
        kind: 'report',
        channel: 'feishu',
        target: webhook,
        subject,
        text: notifier.buildReportTextFeishu(snap),
        refId: snapshotId
      });
      if (res.ok) {
        okChannels.push('feishu');
        pushedTargets.push(notifier.maskFeishu(webhook));
      } else {
        failures.push({ channel: 'feishu', error: res.error || res.code });
      }
    }
  }

  if (okChannels.length) {
    await prisma.finReportSnapshotV1.update({
      where: { id: snapshotId },
      data: { pushedAt: new Date(), pushedTo: pushedTargets.join(','), ts: BigInt(nowMs()) }
    });
  }

  // 没有任何渠道实际投递成功 → 一律视为失败（不得虚报 pushed:true）
  if (!okChannels.length) {
    const errText = failures.length
      ? failures.map(f => `${f.channel}:${f.error}`).join('; ')
      : unknownSubs.length
        ? `订阅渠道无效：${unknownSubs.map(s => s.channel).join(',')}（仅支持 email / wecom）`
        : '无有效投递渠道';
    return { pushed: false, targets: [], channels: [], failures, error: errText };
  }
  return { pushed: true, targets: pushedTargets, channels: okChannels, failures };
};

/** 快照列表 */
const listSnapshots = async (opts = {}) => {
  const where = {};
  if (opts.reportKey) where.reportKey = opts.reportKey;
  if (opts.period) where.period = opts.period;
  const rows = await prisma.finReportSnapshotV1.findMany({
    where,
    orderBy: { generatedAt: 'desc' },
    take: Math.min(200, Number(opts.pageSize) || 50)
  });
  return rows;
};

/** 写文件到导出目录（供下载） */
const writeExport = async (reportKey, period, format) => {
  const data = await build(reportKey, period);
  const dir = path.join(process.cwd(), 'exports', 'finance');
  await fs.promises.mkdir(dir, { recursive: true });
  const ext = format === 'json' ? 'json' : format === 'html' ? 'html' : 'csv';
  const fileName = `${reportKey}_${period}.${ext}`;
  const filePath = path.join(dir, fileName);
  let content;
  if (ext === 'json') content = JSON.stringify(data, null, 2);
  else if (ext === 'html') content = toHtml(data);
  else content = toCsv(data);
  await fs.promises.writeFile(filePath, content, 'utf8');
  return { filePath, fileName, size: Buffer.byteLength(content), format: ext };
};

module.exports = {
  REPORT_KEYS,
  build,
  toCsv,
  toHtml,
  saveSnapshot,
  listSnapshots,
  pushSnapshot,
  buildReportContent,
  upsertSubscription,
  listSubscriptions,
  writeExport,
  _lastMonth
};
