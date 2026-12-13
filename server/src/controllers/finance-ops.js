'use strict';

/**
 * src/controllers/finance-ops.js
 * 账务运营能力入口（I-03 / I-04 / I-06 / I-07 / I-10）
 *
 * GET  /v1/fin/alerts                 异常账务告警列表
 * GET  /v1/fin/alerts/stats           告警概览
 * POST /v1/fin/alerts/:id/ack         认领
 * POST /v1/fin/alerts/:id/resolve     处置完成
 * POST /v1/fin/alerts/:id/ignore      忽略
 * POST /v1/fin/audit/run              手动触发账实差异巡检
 * GET  /v1/fin/audit/rules            校验规则库
 * GET  /v1/fin/categories             受控分类字典（I-10）
 * GET  /v1/fin/recons                 银行对账单列表
 * POST /v1/fin/recons/import          导入银行流水
 * POST /v1/fin/recons/match           自动核销
 * POST /v1/fin/recons/generate        生成对账单
 * GET  /v1/fin/settlements            分账结算单列表
 * GET  /v1/fin/settlements/pending    未结算台账
 * POST /v1/fin/settlements/generate   生成结算单
 * POST /v1/fin/settlements/:id/confirm 确认结算单
 * POST /v1/fin/settlements/:id/pay     执行付款（生成付款凭证）
 * GET  /v1/fin/reports                报表快照列表
 * POST /v1/fin/reports/:key/generate   生成报表快照
 * GET  /v1/fin/reports/:key/export    导出报表（csv/json/html）
 * POST /v1/fin/reports/snapshot/:id/push  推送报表快照
 * GET  /v1/fin/reports/subscriptions  报表订阅列表
 * POST /v1/fin/reports/subscriptions  新增/更新报表订阅
 * GET  /v1/fin/worker/status          财务定时任务状态
 */

const prisma = require('../utils/prisma');
const { success, parsePage, pagedSuccess } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');
const alertsSvc = require('../services/finance-alerts');
const auditSvc = require('../services/finance-audit');
const validationSvc = require('../services/finance-validation');
const categorySvc = require('../services/finance-category');
const reconSvc = require('../services/finance-reconciliation');
const settlementSvc = require('../services/finance-settlement');
const reportsSvc = require('../services/finance-reports');
const workerSvc = require('../services/finance-worker');
const refundSvc = require('../services/order-refund-sync');
const notifierSvc = require('../services/finance-notifier');
const queueSvc = require('../services/finance-push-queue');

// ─────────── 告警 ───────────
const alertList = async ctx => {
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const where = {};
  if (ctx.query.status) where.status = ctx.query.status;
  if (ctx.query.alertType) where.alertType = ctx.query.alertType;
  if (ctx.query.severity) where.severity = ctx.query.severity;
  if (ctx.query.openOnly === '1') where.status = 'open';
  const [rows, total] = await Promise.all([
    prisma.finAlertV1.findMany({
      where,
      skip,
      take,
      orderBy: [{ status: 'asc' }, { lastSeenAt: 'desc' }]
    }),
    prisma.finAlertV1.count({ where })
  ]);
  return pagedSuccess(ctx, rows, total, page, pageSize);
};

const alertStats = async ctx => success(ctx, await alertsSvc.stats());

const alertAck = async ctx => {
  const row = await alertsSvc.ack(ctx.params.id, ctx);
  if (!row) throw new BusinessError('NOT_FOUND', '告警不存在');
  return success(ctx, row);
};

const alertResolve = async ctx => {
  const row = await alertsSvc.resolve(ctx.params.id, ctx, ctx.request.body && ctx.request.body.resolution);
  if (!row) throw new BusinessError('NOT_FOUND', '告警不存在');
  return success(ctx, row);
};

const alertIgnore = async ctx => {
  const row = await alertsSvc.ignore(ctx.params.id, ctx, ctx.request.body && ctx.request.body.reason);
  if (!row) throw new BusinessError('NOT_FOUND', '告警不存在');
  return success(ctx, row);
};

// ─────────── 巡检 ───────────
const auditRun = async ctx => {
  const body = ctx.request.body || {};
  const res = await auditSvc.runAudit({
    only: Array.isArray(body.only) ? body.only : null,
    dryRun: !!body.dryRun,
    notify: body.notify !== false
  });
  if (!body.dryRun) {
    await audit({
      ctx,
      module: 'finance',
      action: 'FIN_AUDIT_RUN',
      targetId: null,
      detail: { checked: res.checked, raised: res.raised, resolved: res.resolved }
    });
  }
  return success(ctx, res);
};

const auditRules = async ctx => success(ctx, { rules: validationSvc.RULES, config: await validationSvc.getConfig() });

// ─────────── 分类字典 ───────────
const categories = async ctx => success(ctx, await categorySvc.loadDictionary());

// ─────────── 银行对账 ───────────
const reconList = async ctx => success(ctx, await reconSvc.listRecons(ctx.query));

const reconImport = async ctx => {
  const body = ctx.request.body || {};
  const res = await reconSvc.importTxns({
    account: body.account,
    rows: body.rows,
    actor: ctx.state.user && ctx.state.user.sub
  });
  await audit({
    ctx,
    module: 'finance',
    action: 'FIN_RECON_IMPORT',
    targetId: null,
    detail: { account: res.account, created: res.created, skipped: res.skipped }
  });
  return success(ctx, res);
};

const reconMatch = async ctx => {
  const body = ctx.request.body || {};
  const res = await reconSvc.matchTxns(body);
  await audit({
    ctx,
    module: 'finance',
    action: 'FIN_RECON_MATCH',
    targetId: null,
    detail: { account: res.account, matched: res.matched, unmatched: res.unmatched }
  });
  return success(ctx, res);
};

const reconGenerate = async ctx => {
  const body = ctx.request.body || {};
  const res = await reconSvc.generateRecon({
    account: body.account,
    month: body.month,
    reconStatus: body.reconStatus || 'draft',
    actor: ctx.state.user && ctx.state.user.sub
  });
  await audit({
    ctx,
    module: 'finance',
    action: 'FIN_RECON_GENERATE',
    targetId: res.recon.id,
    detail: { no: res.recon.reconNo, difference: res.recon.reconDifference }
  });
  return success(ctx, res);
};

// ─────────── 分账结算 ───────────
const settlementList = async ctx => success(ctx, await settlementSvc.listSettlements(ctx.query));

const settlementPending = async ctx => success(ctx, await settlementSvc.pendingSummary(ctx.query));

const settlementGenerate = async ctx => {
  const body = ctx.request.body || {};
  const res = await settlementSvc.generateSettlements({
    period: body.period,
    bizDomain: body.bizDomain || 'ticket',
    payeeName: body.payeeName,
    payeeAccount: body.payeeAccount,
    dueDate: body.dueDate,
    actor: ctx.state.user && ctx.state.user.sub
  });
  await audit({
    ctx,
    module: 'finance',
    action: 'FIN_SETTLEMENT_GENERATE',
    targetId: res.settlement.id,
    detail: { no: res.settlement.settlementNo, created: res.created }
  });
  return success(ctx, res);
};

const settlementConfirm = async ctx => {
  const row = await settlementSvc.confirmSettlement(ctx.params.id, ctx.state.user && ctx.state.user.sub);
  if (!row) throw new BusinessError('NOT_FOUND', '结算单不存在');
  return success(ctx, row);
};

const settlementPay = async ctx => {
  const body = ctx.request.body || {};
  const res = await settlementSvc.paySettlement({
    id: ctx.params.id,
    actor: ctx.state.user && ctx.state.user.sub,
    paidAt: body.paidAt,
    remark: body.remark
  });
  await audit({
    ctx,
    module: 'finance',
    action: 'FIN_SETTLEMENT_PAY',
    targetId: res.settlement.id,
    detail: { no: res.settlement.settlementNo, voucherNo: res.ledger.voucherNo }
  });
  return success(ctx, res);
};

// ─────────── 报表 ───────────
const reportList = async ctx => success(ctx, await reportsSvc.listSnapshots(ctx.query));

const reportGenerate = async ctx => {
  const body = ctx.request.body || {};
  const res = await reportsSvc.saveSnapshot(ctx.params.key, body.period, {
    periodType: body.periodType || 'month',
    status: body.status || 'final',
    actor: ctx.state.user && ctx.state.user.sub
  });
  await audit({
    ctx,
    module: 'finance',
    action: 'FIN_REPORT_GENERATE',
    targetId: res.snapshot.id,
    detail: { key: ctx.params.key, period: res.snapshot.period, rows: res.snapshot.rowCount }
  });
  return success(ctx, {
    id: res.snapshot.id,
    period: res.snapshot.period,
    rowCount: res.snapshot.rowCount,
    checksum: res.snapshot.checksum
  });
};

const reportExport = async ctx => {
  const format = String(ctx.query.format || 'csv').toLowerCase();
  if (!['csv', 'json', 'html'].includes(format)) {
    throw new BusinessError('VALIDATION_ERROR', 'format 仅支持 csv / json / html');
  }
  const res = await reportsSvc.writeExport(ctx.params.key, ctx.query.period, format);
  return success(ctx, res);
};

const reportPush = async ctx => {
  const res = await reportsSvc.pushSnapshot(ctx.params.id);
  if (!res.pushed && res.error) {
    // 推送失败不抛错（快照已生成），把原因带回前端
    return success(ctx, { ...res, pushedAt: null });
  }
  return success(ctx, res);
};

const subscriptionList = async ctx => success(ctx, await reportsSvc.listSubscriptions(ctx.query.reportKey));

const subscriptionUpsert = async ctx => {
  const body = ctx.request.body || {};
  if (!body.reportKey || !body.target) {
    throw new BusinessError('VALIDATION_ERROR', 'reportKey 与 target 必填');
  }
  // channel 白名单校验：未知值会被 pushSnapshot 静默跳过（不投递也不报错），
  //   用户会看到"订阅已添加"却永远收不到 —— 与 D1 同类的静默失败，必须入口拦死。
  const channel = String(body.channel || 'email').toLowerCase();
  const ALLOWED = ['email', 'wecom', 'feishu'];
  if (!ALLOWED.includes(channel)) {
    throw new BusinessError('VALIDATION_ERROR', `不支持的推送渠道：${channel}（可选：${ALLOWED.join(' / ')}）`);
  }
  const row = await reportsSvc.upsertSubscription({
    reportKey: body.reportKey,
    channel,
    target: body.target,
    roleFilter: body.roleFilter,
    enabled: body.enabled !== false,
    actor: ctx.state.user && ctx.state.user.sub
  });
  return success(ctx, row);
};

const workerStatus = async ctx => success(ctx, workerSvc.status());

// ─────────── 退款审批工作流（I-09）───────────
const refundApply = async ctx => {
  const body = ctx.request.body || {};
  const orderId = String(body.orderId || ctx.params.id || '').trim();
  if (!orderId) throw new BusinessError('VALIDATION_ERROR', 'orderId 必填');
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new BusinessError('NOT_FOUND', '订单不存在');
  const res = await refundSvc.requestRefund(order, {
    reason: body.reason,
    channel: body.channel,
    actor: ctx.state.user && ctx.state.user.sub,
    ctx
  });
  return success(ctx, res);
};

const refundPending = async ctx => {
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const res = await refundSvc.listPendingRefunds({ skip, take, page, pageSize });
  return pagedSuccess(ctx, res.rows, res.total, page, pageSize);
};

const refundApprove = async ctx => {
  const body = ctx.request.body || {};
  const res = await refundSvc.approveRefund(ctx.params.id, {
    actor: ctx.state.user && ctx.state.user.sub,
    reason: body.reason,
    ctx
  });
  await audit({
    ctx,
    module: 'finance',
    action: 'REFUND_APPROVE',
    targetId: ctx.params.id,
    detail: { synced: res.synced, voucherNo: res.ledger && res.ledger.voucherNo }
  });
  return success(ctx, res);
};

const refundReject = async ctx => {
  const body = ctx.request.body || {};
  const row = await refundSvc.rejectRefund(ctx.params.id, {
    actor: ctx.state.user && ctx.state.user.sub,
    reason: body.reason,
    ctx
  });
  return success(ctx, row);
};

// ─────────── 财务配置与推送日志（补建 G2 / G3）───────────
const CONFIG_KEYS = [
  'FINANCE_WORKER_ENABLED',
  'FINANCE_AUDIT_INTERVAL_MIN',
  'FINANCE_REPORT_DAY',
  'FINANCE_REPORT_PUSH_HOUR',
  'FINANCE_REPORT_PUSH_MINUTE',
  'FINANCE_REPORT_PUSH',
  'FINANCE_REPORT_EMAIL_ENABLED',
  'FINANCE_REPORT_WECOM_ENABLED',
  'FINANCE_REPORT_FEISHU_ENABLED',
  'FINANCE_ALERT_EMAILS',
  'FINANCE_ALERT_WECOM_WEBHOOK',
  'FINANCE_FEISHU_WEBHOOK',
  'FINANCE_ALERT_FEISHU_WEBHOOK',
  'FINANCE_FEISHU_SECRET',
  'FINANCE_ALERT_FEISHU_SECRET',
  'FINANCE_ALERT_LEVEL',
  'FINANCE_PUSH_RETRY_MAX',
  'FINANCE_VAT_OUTPUT_RATE'
];

/** 读取财务配置（敏感值脱敏） */
const configGet = async ctx => {
  const runtimeConfig = require('../services/runtime-config');
  const registry = require('../config/registry');
  const items = {};
  for (const key of CONFIG_KEYS) {
    const item = registry.getItem(key);
    const value = runtimeConfig.get(key);
    items[key] = {
      label: (item && item.label) || key,
      type: (item && item.type) || 'string',
      desc: (item && item.desc) || '',
      secret: !!(item && item.secret),
      // secret 项只回传是否已配置 + 脱敏值，绝不回传明文
      value: item && item.secret ? (value ? String(value).slice(0, 6) + '****' : '') : value,
      configured: value !== undefined && value !== null && String(value) !== ''
    };
  }
  return success(ctx, { items, channels: await notifierSvc.channelsOf('alert') });
};

/**
 * 归一化配置保存载荷（可单测）
 *
 * secret 项的三种语义：
 *   1) 回传脱敏值（含 ****）→ 不修改（前端展示值回传）
 *   2) 回传空串 且当前**确有**配置 → 清除该 secret（clear:true，runtime-config.saveBatch 支持）
 *   3) 回传空串 且当前未配置 → 跳过（不写空行，避免污染 settings 表）
 *
 * @param {object} payload 键值对（key → value）
 * @param {object} registry 配置注册表（需 getItem）
 * @param {object} runtimeConfig 运行时配置（需 get）
 * @returns {Array<{key:string,value:any,clear?:boolean}>}
 */
const buildConfigSaveList = (payload, registry, runtimeConfig) => {
  const list = [];
  for (const [key, raw] of Object.entries(payload || {})) {
    if (!CONFIG_KEYS.includes(key)) continue;
    const item = registry.getItem(key);
    if (!item) continue;
    if (item.secret) {
      const v = String(raw == null ? '' : raw);
      if (v.includes('****')) continue; // 脱敏值回传 → 不修改
      if (v === '') {
        const cur = runtimeConfig.get(key);
        if (cur === undefined || cur === null || String(cur) === '') continue; // 本来就没配 → 跳过
        list.push({ key, value: '', clear: true }); // 已配置 + 清空输入 → 清除该项
        continue;
      }
      list.push({ key, value: v });
      continue;
    }
    list.push({ key, value: raw });
  }
  return list;
};

/** 保存财务配置 */
const configSave = async ctx => {
  const body = ctx.request.body || {};
  const payload = body.items && typeof body.items === 'object' ? body.items : body;
  const runtimeConfig = require('../services/runtime-config');
  const registry = require('../config/registry');
  const list = buildConfigSaveList(payload, registry, runtimeConfig);
  if (!list.length) {
    // payload 里含已知配置键但都无需变更（例如清除一个本就未配置的敏感项）→ 视为有效请求，静默返回
    const anyKnown = Object.keys(payload || {}).some(k => CONFIG_KEYS.includes(k));
    if (!anyKnown) throw new BusinessError('VALIDATION_ERROR', '没有需要保存的配置项');
    return success(ctx, { saved: [], changes: [] });
  }
  const changes = await runtimeConfig.saveBatch(list, (ctx.state.user && ctx.state.user.sub) || 'system');
  await audit({
    ctx,
    module: 'finance',
    action: 'FIN_CONFIG_UPDATE',
    targetId: 'finance-config',
    detail: { keys: changes.map(c => c.key) }
  });
  return success(ctx, { saved: changes.map(c => c.key), changes });
};

/** 测试推送（返回真实投递结果） */
/**
 * GET /v1/fin/config/mail-diagnose —— 邮件通道诊断
 * ---------------------------------------------------------------------------
 * 2026-11 出现过 critical 告警「平台收款账户银行对账认证失败 AUTH_FAILED 535」，
 * 实际根因与银行无关：163 SMTP 授权码失效导致账务邮件发不出去，告警邮件本身也发不出，
 * 于是同一条 AUTH_FAILED 反复累积成 critical。
 *
 * 这里把「账号是否配置 / 最近一次失败原因 / 可执行处置」一次说清，避免再去翻日志。
 */
const mailDiagnose = async ctx => {
  const smtp = require('../services/smtp-sender');
  const info = smtp.mailerInfo();
  const lastFail = await prisma.finPushLogV1.findFirst({
    where: { channel: 'email', status: 'failed' },
    orderBy: { updatedAt: 'desc' }
  });
  const lastOk = await prisma.finPushLogV1.findFirst({
    where: { channel: 'email', status: 'success' },
    orderBy: { updatedAt: 'desc' }
  });
  const recentFailCount = await prisma.finPushLogV1.count({
    where: { channel: 'email', status: 'failed', updatedAt: { gte: new Date(Date.now() - 30 * 86400000) } }
  });
  const errText = String((lastFail && lastFail.error) || '');
  let code = null,
    hint = null;
  if (/535|AUTH_FAILED|authentication/i.test(errText)) {
    code = 'SMTP_AUTH_FAILED';
    hint =
      'SMTP 认证失败（535）：163 邮箱必须使用「客户端授权码」而非登录密码；请到 系统配置 → 邮件通知 → SMTP 授权码 重新填写，并在 163 邮箱设置中确认已开启 SMTP 服务、授权码未过期。';
  } else if (/timeout|ETIMEDOUT/i.test(errText)) {
    code = 'SMTP_TIMEOUT';
    hint = '连接超时：检查服务器出网 465 端口是否被安全组拦截。';
  } else if (/ENOTFOUND|ECONNREFUSED|ECONNRESET/i.test(errText)) {
    code = 'SMTP_CONNECT_FAILED';
    hint = '连接失败：核对 SMTP 主机与端口（163 为 smtp.163.com:465，SSL 直连）。';
  } else if (errText) {
    hint = '最近一次失败原因见下方原文；如无法判断，可先在 系统配置 中重填授权码再测。';
  }
  const channels = await notifierSvc.channelsOf('alert');
  // ready 语义修正：配置项齐全 ≠ 通道可用。认证类失败（535）时配置虽全，实际发不出去，
  // 因此单独给出 authSuspect 与 readyText，避免运维把「配置齐全」误读成「通道正常」。
  const authSuspect = code === 'SMTP_AUTH_FAILED';
  const readyReal = Boolean(info.ready) && !authSuspect;
  const readyText = !info.ready
    ? '配置不完整：请先补齐 SMTP 主机/端口/账号/授权码'
    : authSuspect
      ? '配置齐全，但最近一次发送因授权码失效被拒（535），请重填授权码后重测'
      : '配置齐全且最近无认证类失败';
  return success(ctx, {
    ready: readyReal,
    configured: Boolean(info.ready),
    authSuspect,
    readyText,
    account: { host: info.host, port: info.port, secure: info.secure, user: info.user, from: info.from },
    recipientsConfigured: channels.indexOf('email') >= 0,
    lastFailure: lastFail ? { at: lastFail.updatedAt, subject: lastFail.subject, error: errText.slice(0, 300) } : null,
    lastSuccess: lastOk ? { at: lastOk.updatedAt, subject: lastOk.subject } : null,
    recentFailCount,
    code,
    hint,
    configLocation: '系统配置 → 邮件通知（SMTP 授权码 / SMTP 账号）；财务 → 配置 → 告警收件人',
    testEntry: '本卡片「运行诊断」；发送验证用「测试邮件推送」'
  });
};

const configTestPush = async ctx => {
  const body = ctx.request.body || {};
  const channel = ['email', 'wecom', 'feishu'].includes(body.channel) ? body.channel : 'email';
  const subject = body.subject || '[财务中心] 推送测试';
  const text = body.text || '这是一条来自财务中心的测试推送，收到即表示通道正常。';
  if (channel === 'email') {
    const recipients = await queueSvc.getAlertRecipients();
    if (!recipients.length) throw new BusinessError('VALIDATION_ERROR', '未配置告警收件人 FINANCE_ALERT_EMAILS');
    const res = await queueSvc.deliver({
      kind: 'alert',
      channel: 'email',
      target: recipients.join(','),
      subject,
      text,
      refId: null
    });
    return success(ctx, { channel, ok: res.ok, error: res.error || null });
  }
  if (channel === 'wecom') {
    const webhook = notifierSvc.wecomWebhookOf();
    if (!webhook) throw new BusinessError('VALIDATION_ERROR', '未配置企微 Webhook');
    const res = await queueSvc.deliver({
      kind: 'alert',
      channel: 'wecom',
      target: webhook,
      subject,
      markdown: `## 📮 财务中心推送测试\n> ${text}`,
      refId: null
    });
    return success(ctx, { channel, ok: res.ok, error: res.error || null });
  }
  const feishuWebhook = notifierSvc.feishuWebhookOf();
  if (!feishuWebhook) throw new BusinessError('VALIDATION_ERROR', '未配置飞书 Webhook');
  const fres = await queueSvc.deliver({
    kind: 'alert',
    channel: 'feishu',
    target: feishuWebhook,
    subject,
    text: `【财务中心推送测试】\n${text}`,
    refId: null
  });
  return success(ctx, { channel, ok: fres.ok, error: fres.error || null });
};

/** 推送日志列表 */
const pushLogList = async ctx => {
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const where = {};
  if (ctx.query.kind) where.kind = ctx.query.kind;
  if (ctx.query.channel) where.channel = ctx.query.channel;
  if (ctx.query.status) where.status = ctx.query.status;
  const [rows, total] = await Promise.all([
    prisma.finPushLogV1.findMany({
      where,
      skip,
      take,
      orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }]
    }),
    prisma.finPushLogV1.count({ where })
  ]);
  return pagedSuccess(ctx, rows, total, page, pageSize);
};

/** 手动重试单条推送 */
const pushLogRetry = async ctx => {
  const res = await queueSvc.retryOne(ctx.params.id);
  if (!res.ok) throw new BusinessError('VALIDATION_ERROR', res.error || '重试失败');
  await audit({
    ctx,
    module: 'finance',
    action: 'FIN_PUSH_RETRY',
    targetId: ctx.params.id,
    detail: { ok: true }
  });
  return success(ctx, res);
};

/**
 * GET /v1/fin/reports/export-file/:fileName —— 下载刚导出的报表文件
 * 安全约束：仅允许 exports/finance/ 下符合命名规则的文件（reportKey_period.ext），
 * 解析后必须仍在根目录内（防目录穿越）。CSV 带 UTF-8 BOM，Excel 双击直开。
 */
const EXPORT_NAME_RE = /^[a-z][a-z0-9_]{0,40}_\d{4}-\d{2}\.(csv|json|html)$/;
const reportExportFile = async ctx => {
  const fs = require('fs');
  const path = require('path');
  const fileName = String(ctx.params.fileName || '');
  if (!EXPORT_NAME_RE.test(fileName)) {
    throw new BusinessError('VALIDATION_ERROR', '文件名不合法');
  }
  const root = path.resolve(process.cwd(), 'exports', 'finance');
  const abs = path.resolve(root, fileName);
  if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new BusinessError('NOT_FOUND', '文件不存在或已清理，请重新导出');
  }
  const stat = fs.statSync(abs);
  const ext = fileName.split('.').pop();
  const mime =
    ext === 'csv'
      ? 'text/csv; charset=utf-8'
      : ext === 'json'
        ? 'application/json; charset=utf-8'
        : 'text/html; charset=utf-8';
  ctx.set('Content-Type', mime);
  ctx.set('Content-Length', String(stat.size));
  ctx.set(
    'Content-Disposition',
    `attachment; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
  );
  ctx.set('Cache-Control', 'no-store');
  ctx.set('X-Content-Type-Options', 'nosniff');
  ctx.status = 200;
  ctx.body = fs.createReadStream(abs);
};

module.exports = {
  alertList,
  alertStats,
  alertAck,
  alertResolve,
  alertIgnore,
  auditRun,
  auditRules,
  categories,
  reconList,
  reconImport,
  reconMatch,
  reconGenerate,
  settlementList,
  settlementPending,
  settlementGenerate,
  settlementConfirm,
  settlementPay,
  reportList,
  reportGenerate,
  reportExport,
  reportExportFile,
  reportPush,
  subscriptionList,
  subscriptionUpsert,
  workerStatus,
  refundApply,
  refundPending,
  refundApprove,
  refundReject,
  configGet,
  configSave,
  configTestPush,
  mailDiagnose,
  pushLogList,
  pushLogRetry,
  buildConfigSaveList
};
