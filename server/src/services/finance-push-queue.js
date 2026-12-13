'use strict';

/**
 * src/services/finance-push-queue.js
 * 推送可靠性层（补建方案 G3）：落库 + 重试 + 失败告警
 *
 * 整改前的致命缺口：
 *   finance-alerts.notify  catch 后仅 console.error 后 return false
 *   finance-reports.pushSnapshot catch 后仅返回 error 字符串
 *   → 邮件发不出去 = 告警静默丢失。财务以为系统在工作，实际没人收到通知。
 *
 * 本模块把"推送"从"尽力而为的副作用"变成"可追溯的持久化投递"：
 *   ① 发送前先落库（status=pending），发送后回写 success / failed
 *   ② 失败进入重试队列，由 finance-worker 巡检批次顺带重试（不新增定时器）
 *   ③ 退避策略：1min → 5min → 30min，超过上限产生 critical 告警
 *   ④ 重试耗尽产生的告警标记 noNotify，避免"推送挂了 → 告警 → 更多推送"的自激循环
 *
 * 兜底：即使邮件与企微全部失效，失败记录仍在 fin_push_logs_v1，
 *   后台财务中心首页会显示未读失败推送数红点 —— 保证"推送挂了"这件事一定看得见。
 */

const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const logger = require('../utils/logger');
const notifier = require('./finance-notifier');

/** 重试退避（毫秒） */
const BACKOFF_MS = [60 * 1000, 5 * 60 * 1000, 30 * 60 * 1000];

/** 告警通道最低推送级别：低于该级别不推送 */
const LEVEL_RANK = { info: 1, warning: 2, critical: 3 };

const maxRetryOf = () => {
  try {
    const runtimeConfig = require('./runtime-config');
    const n = Number(runtimeConfig.getNum('FINANCE_PUSH_RETRY_MAX') ?? 3);
    return Number.isFinite(n) && n >= 0 ? n : 3;
  } catch (e) {
    return 3;
  }
};

/** 告警最低推送级别 */
const minLevelOf = () => {
  try {
    const runtimeConfig = require('./runtime-config');
    const s = String(runtimeConfig.getStr('FINANCE_ALERT_LEVEL') || 'warning').trim();
    return LEVEL_RANK[s] ? s : 'warning';
  } catch (e) {
    return 'warning';
  }
};

/** 是否达到推送级别门槛 */
const levelAllowed = severity => (LEVEL_RANK[severity] || 0) >= (LEVEL_RANK[minLevelOf()] || 0);

/**
 * 重建一条推送记录的内容（2026-12-10 修复 D3）
 *
 * 缺陷：原文只在内存里，push_logs 表没有正文列 → 重投时正文只能退化为
 *   alert.detail 甚至空字符串 ''：
 *     - report 类型：refId 是 snapshotId，去 fin_alert_v1 查必然为 null
 *       → 走 else 分支 → 发出「正文为空的邮件」，却被记为 success（虚报送达）
 *     - alert 类型：只发 detail，丢掉标题/级别/发生次数/时间线
 *   空信比不发更危险 —— 收件人以为收到了报表，实际什么都没收到。
 *
 * 修复：按 kind + refId 从源数据重建正文，与首次投递使用同一套内容构建逻辑。
 *   两条现实约束决定了方案选择：
 *     ① alert / report 两类推送**必然带 refId**（alert.id / snapshot.id），
 *        故重建在正常路径上必然成功 → 正文完整。
 *     ② 不新增 push_logs 正文列：避免又一次 schema 变更与生产迁移风险
 *        （上一轮迁移 0020 曾触发回滚与 WAL 故障），历史脏数据走兜底即可。
 *
 * @param {object} row finPushLogV1 行
 * @returns {Promise<{ok:boolean, subject?:string, text?:string, markdown?:string, degraded?:boolean, error?:string}>}
 */
const rebuildContent = async row => {
  const kind = row.kind === 'report' ? 'report' : 'alert';
  try {
    if (kind === 'report') {
      if (!row.refId) return fallbackContent(row, '缺少快照引用');
      const reports = require('./finance-reports');
      const snap = await prisma.finReportSnapshotV1.findUnique({ where: { id: row.refId } });
      if (!snap) return fallbackContent(row, '快照已不存在');
      const content = reports.buildReportContent(snap);
      return {
        ok: true,
        subject: row.subject || content.subject,
        text: content.text,
        markdown: notifier.buildReportMarkdown(snap)
      };
    }
    if (!row.refId) return fallbackContent(row, '缺少告警引用');
    const alert = await prisma.finAlertV1.findUnique({ where: { id: row.refId } });
    if (!alert) return fallbackContent(row, '告警已不存在');
    return {
      ok: true,
      subject: row.subject || `[账务告警][${alert.severity}] ${alert.title}`,
      text: buildAlertText(alert),
      markdown: notifier.buildAlertMarkdown(alert)
    };
  } catch (e) {
    logger.error({ err: (e && e.message) || String(e) }, '[finance-push-queue] 重建推送正文失败');
    return fallbackContent(row, (e && e.message) || String(e));
  }
};

/**
 * 正文无法重建时的兜底（2026-12-10 修复 D3）
 *
 * 绝不允许发出「正文完全为空」的邮件 —— 那会被记为 success（虚报送达），
 * 比明确告知失败更危险。兜底正文至少包含主题与失败原因，
 * 让收件人一眼看出这是重投的降级内容，并保留 error 记录供后台追溯。
 */
const fallbackContent = (row, reason) => {
  const subject = row.subject || '[财务推送]';
  const text = [
    subject,
    '',
    '（本次为重投降级内容：原始正文无法重建）',
    `原因：${reason}`,
    row.error ? `上次失败原因：${row.error}` : '',
    '',
    '如需完整内容，请登录后台财务中心查看对应记录。'
  ]
    .filter(Boolean)
    .join('\n');
  logger.warn({ id: row.id, kind: row.kind, reason }, '[finance-push-queue] 推送正文无法重建，使用降级内容');
  return { ok: true, subject, text, degraded: true };
};

/** 告警邮件正文（与首次投递完全一致，保证重投内容等价） */
const buildAlertText = alert => {
  return [
    `告警编号：${alert.alertNo}`,
    `类型：${alert.alertType}`,
    `级别：${alert.severity}`,
    `标题：${alert.title}`,
    `详情：${alert.detail || '-'}`,
    `发生次数：${alert.occurrences}`,
    `首次发现：${alert.firstSeenAt ? new Date(alert.firstSeenAt).toLocaleString('zh-CN') : '-'}`,
    `最近发现：${alert.lastSeenAt ? new Date(alert.lastSeenAt).toLocaleString('zh-CN') : '-'}`,
    '',
    '请登录后台财务中心处理。'
  ].join('\n');
};

/**
 * 投递一条推送（落库 → 发送 → 回写）
 * @param {object} p { kind:'alert'|'report', channel:'email'|'wecom'|'feishu', target, subject, text, markdown, refId, alert }
 * @returns {Promise<{ok:boolean, logId:string, code?:string, error?:string}>}
 */
const deliver = async p => {
  const kind = p.kind === 'report' ? 'report' : 'alert';
  const channel = ['email', 'wecom', 'feishu'].includes(p.channel) ? p.channel : 'email';
  const subject = String(p.subject || '').slice(0, 300);
  const masked =
    channel === 'wecom'
      ? notifier.maskTarget(p.target)
      : channel === 'feishu'
        ? notifier.maskFeishu(p.target)
        : String(p.target || '').slice(0, 300);

  // ① 先落库（pending）—— 即使发送进程崩溃，也留下"本该发"的痕迹
  const id = idByCtx('fpush', 12, nanoid);
  const now = new Date();
  try {
    await prisma.finPushLogV1.create({
      data: {
        id,
        kind,
        channel,
        target: masked,
        subject,
        refId: p.refId || null,
        status: 'pending',
        attempt: 0,
        createdAt: now,
        updatedAt: now,
        ts: BigInt(nowMs())
      }
    });
  } catch (e) {
    logger.error({ err: (e && e.message) || String(e) }, '[finance-push-queue] 推送日志落库失败');
    // 落库失败不阻断发送，但要注意这会导致无法重试
  }

  // ② 实际发送
  const res =
    channel === 'wecom'
      ? await notifier.sendWecom({ webhook: p.target, markdown: p.markdown })
      : channel === 'feishu'
        ? await notifier.sendFeishu({ webhook: p.target, title: subject, text: p.text || p.markdown || '' })
        : await notifier.sendEmail(p.target, subject, p.text || '');

  // ③ 回写结果
  const attempt = 1;
  const failed = !res.ok;
  const nextRetryAt =
    failed && attempt <= maxRetryOf()
      ? new Date(Date.now() + BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)])
      : null;
  try {
    await prisma.finPushLogV1.update({
      where: { id },
      data: {
        status: failed ? 'failed' : 'success',
        attempt,
        error: failed ? String(res.error || res.code || 'unknown').slice(0, 500) : null,
        nextRetryAt,
        updatedAt: new Date(),
        ts: BigInt(nowMs())
      }
    });
  } catch (e) {
    logger.error({ err: (e && e.message) || String(e) }, '[finance-push-queue] 推送日志回写失败');
  }

  if (failed) {
    logger.warn(
      { kind, channel, code: res.code, error: res.error, refId: p.refId },
      '[finance-push-queue] 推送失败，已记录待重试'
    );
  }
  return { ok: !failed, logId: id, code: res.code, error: res.error };
};

/**
 * 发送告警通知（多通道）
 * @returns {Promise<{notified:boolean, channels:string[], failures:object[]}>}
 */
const notifyAlert = async (alert, opts = {}) => {
  const channels =
    Array.isArray(opts.channels) && opts.channels.length ? opts.channels : await notifier.channelsOf('alert');
  const okChannels = [];
  const failures = [];
  const subject = `[账务告警][${alert.severity}] ${alert.title}`;
  const text = buildAlertText(alert);
  const markdown = notifier.buildAlertMarkdown(alert);

  // 级别门槛过滤
  if (!levelAllowed(alert.severity)) {
    return { notified: false, channels: [], failures: [], skipped: 'level_below_threshold' };
  }

  for (const channel of channels) {
    if (channel === 'email') {
      const recipients = await getAlertRecipients();
      if (!recipients.length) {
        failures.push({ channel, error: '未配置收件人 FINANCE_ALERT_EMAILS' });
        continue;
      }
      const res = await deliver({
        kind: 'alert',
        channel: 'email',
        target: recipients.join(','),
        subject,
        text,
        refId: alert.id
      });
      if (res.ok) okChannels.push('email');
      else failures.push({ channel, error: res.error || res.code });
    } else if (channel === 'wecom') {
      const webhook = notifier.wecomWebhookOf();
      const res = await deliver({
        kind: 'alert',
        channel: 'wecom',
        target: webhook,
        subject,
        markdown,
        refId: alert.id
      });
      if (res.ok) okChannels.push('wecom');
      else failures.push({ channel, error: res.error || res.code });
    } else if (channel === 'feishu') {
      const webhook = notifier.feishuWebhookOf();
      const res = await deliver({
        kind: 'alert',
        channel: 'feishu',
        target: webhook,
        subject,
        text: notifier.buildAlertTextFeishu(alert),
        refId: alert.id
      });
      if (res.ok) okChannels.push('feishu');
      else failures.push({ channel, error: res.error || res.code });
    }
  }

  // 记录实际成功的渠道
  if (okChannels.length) {
    try {
      await prisma.finAlertV1.update({
        where: { id: alert.id },
        data: {
          notified: true,
          notifiedAt: new Date(),
          notifiedChannels: JSON.stringify(okChannels),
          ts: BigInt(nowMs())
        }
      });
    } catch (e) {
      logger.error({ err: (e && e.message) || String(e) }, '[finance-push-queue] 告警通知状态回写失败');
    }
  }
  return { notified: okChannels.length > 0, channels: okChannels, failures };
};

/** 读取告警收件人 */
const getAlertRecipients = async () => {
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
 * 重试待推送记录（由 finance-worker 巡检批次顺带调用）
 * @returns {Promise<{retried:number, succeeded:number, failed:number}>}
 */
const retryPending = async (limit = 20) => {
  const now = new Date();
  let rows = [];
  try {
    rows = await prisma.finPushLogV1.findMany({
      where: { status: 'failed', nextRetryAt: { lte: now } },
      orderBy: { updatedAt: 'asc' },
      take: Math.min(50, Math.max(1, Number(limit) || 20))
    });
  } catch (e) {
    logger.error({ err: (e && e.message) || String(e) }, '[finance-push-queue] 拉取待重试记录失败');
    return { retried: 0, succeeded: 0, failed: 0 };
  }
  if (!rows.length) return { retried: 0, succeeded: 0, failed: 0 };

  let succeeded = 0;
  let failed = 0;
  for (const row of rows) {
    const attempt = (row.attempt || 0) + 1;
    // 原始 target 在 webhook 渠道被脱敏，无法原样重投 → 企微失败记录不做自动重试
    if (row.channel === 'wecom') {
      await prisma.finPushLogV1.update({
        where: { id: row.id },
        data: {
          attempt,
          status: 'failed',
          error: '企微 target 已脱敏，需人工重投',
          nextRetryAt: null,
          updatedAt: new Date(),
          ts: BigInt(nowMs())
        }
      });
      failed += 1;
      continue;
    }
    // 飞书：target 同样脱敏，但飞书 webhook 是全局单值（不像企微可按订阅各自配置），
    // 因此可用全局配置原样重投，无需人工介入。
    if (row.channel === 'feishu') {
      const webhook = notifier.feishuWebhookOf();
      if (!webhook) {
        await prisma.finPushLogV1.update({
          where: { id: row.id },
          data: {
            attempt,
            status: 'failed',
            error: '飞书 Webhook 未配置，无法重投',
            nextRetryAt: null,
            updatedAt: new Date(),
            ts: BigInt(nowMs())
          }
        });
        failed += 1;
        continue;
      }
      const feishuContent = await rebuildContent(row);
      const fres = await notifier.sendFeishu({
        webhook,
        title: feishuContent.subject || '[财务推送]',
        text: feishuContent.text || feishuContent.subject || ''
      });
      const exhausted = !fres.ok && attempt > maxRetryOf();
      await prisma.finPushLogV1.update({
        where: { id: row.id },
        data: {
          attempt,
          status: fres.ok ? 'success' : 'failed',
          error: fres.ok ? null : String(fres.error || fres.code || 'unknown').slice(0, 500),
          nextRetryAt: exhausted
            ? null
            : fres.ok
              ? null
              : new Date(Date.now() + BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)]),
          updatedAt: new Date(),
          ts: BigInt(nowMs())
        }
      });
      if (fres.ok) succeeded += 1;
      else failed += 1;
      continue;
    }
    // 邮件：target 未脱敏，可原样重投
    // 正文必须重建（修复 D3）：否则 report 类型会发出空正文邮件却记 success
    const content = await rebuildContent(row);
    const res = await notifier.sendEmail(row.target, content.subject || '[财务推送]', content.text || '');
    const ok = res.ok;
    const exhausted = !ok && attempt > maxRetryOf();
    await prisma.finPushLogV1.update({
      where: { id: row.id },
      data: {
        attempt,
        status: ok ? 'success' : 'failed',
        error: ok ? null : String(res.error || res.code || 'unknown').slice(0, 500),
        nextRetryAt:
          ok || exhausted ? null : new Date(Date.now() + BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)]),
        updatedAt: new Date(),
        ts: BigInt(nowMs())
      }
    });
    if (ok) succeeded += 1;
    else {
      failed += 1;
      if (exhausted) await raisePushFailedAlert(row, attempt);
    }
  }
  return { retried: rows.length, succeeded, failed };
};

/**
 * 重试耗尽 → 产生投递失败告警（标记 notify:false，避免自激循环）
 * ---------------------------------------------------------------------------
 * 分级口径（避免单通道故障冒充「告警全面失效」刷 critical）：
 *   - 同一通知（kind + refId）已有其它通道**成功送达** → 降级 warning，标题注明「已由 X 通道送达」
 *   - 失败原因是 SMTP 认证类（535 / AUTH_FAILED）→ 附「授权码失效」处置提示
 *   - 全部通道均失败 → 保持 critical（这才是真正的告警断链）
 */
const raisePushFailedAlert = async (row, attempt) => {
  try {
    const alerts = require('./finance-alerts');
    const errText = String(row.error || '');
    const authFail = /AUTH_FAILED|\b535\b/.test(errText);

    let deliveredElsewhere = [];
    if (row.refId) {
      const ok = await prisma.finPushLogV1.findMany({
        where: { refId: row.refId, kind: row.kind, status: 'success', channel: { not: row.channel } },
        select: { channel: true },
        take: 5
      });
      deliveredElsewhere = [...new Set(ok.map(r => r.channel))];
    }

    const CH = { email: '邮件', feishu: '飞书', wecom: '企业微信' };
    const others = deliveredElsewhere.map(c => CH[c] || c).join('、');
    const severity = deliveredElsewhere.length ? 'warning' : 'critical';
    const extra = deliveredElsewhere.length
      ? `；同一通知已由「${others}」通道成功送达，告警未断链`
      : '；所有通道均未送达，告警已断链，请立即处置';
    const authHint = authFail
      ? '；处置：163 邮箱须用「客户端授权码」（非登录密码），到 系统配置 → 邮件通知 重填后点「测试邮件推送」验证'
      : '';

    await alerts.raise({
      type: 'push_delivery_failed',
      severity,
      title: `推送投递失败（${CH[row.channel] || row.channel}）${deliveredElsewhere.length ? ' · 已有备用通道送达' : ''}`,
      detail: `目标：${row.target || '-'}；尝试 ${attempt} 次仍失败；原因：${errText || '-'}${extra}${authHint}`,
      bizType: 'finance_push',
      bizId: row.id,
      fingerprint: `push_fail:${row.channel}:${row.refId || row.id}`,
      notify: false // 关键：不再触发推送，避免循环
    });
  } catch (e) {
    logger.error({ err: (e && e.message) || String(e) }, '[finance-push-queue] 推送失败告警产生失败');
  }
};

/** 手动重试单条（后台按钮） */
const retryOne = async id => {
  const row = await prisma.finPushLogV1.findUnique({ where: { id } });
  if (!row) return { ok: false, error: '记录不存在' };
  if (row.status === 'success') return { ok: true, skipped: 'already_success' };
  const attempt = (row.attempt || 0) + 1;
  // 正文重建（修复 D3）：手动重投同样不得发出空正文邮件
  const content = await rebuildContent(row);
  const res =
    row.channel === 'wecom'
      ? await notifier.sendWecom({
          webhook: notifier.wecomWebhookOf(),
          markdown: content.markdown || content.subject || ''
        })
      : row.channel === 'feishu'
        ? await notifier.sendFeishu({
            webhook: notifier.feishuWebhookOf(),
            title: content.subject || '[财务推送]',
            text: content.text || content.subject || ''
          })
        : await notifier.sendEmail(row.target, content.subject || '[财务推送]', content.text || '');
  await prisma.finPushLogV1.update({
    where: { id },
    data: {
      attempt,
      status: res.ok ? 'success' : 'failed',
      error: res.ok ? null : String(res.error || res.code || 'unknown').slice(0, 500),
      nextRetryAt: null,
      updatedAt: new Date(),
      ts: BigInt(nowMs())
    }
  });
  return { ok: !!res.ok, error: res.error };
};

/** 推送日志查询（后台） */
const listLogs = async (opts = {}) => {
  const where = {};
  if (opts.kind) where.kind = opts.kind;
  if (opts.channel) where.channel = opts.channel;
  if (opts.status) where.status = opts.status;
  const take = Math.min(200, Math.max(1, Number(opts.pageSize) || 50));
  const skip = Math.max(0, (Number(opts.page) || 1) - 1) * take;
  const [rows, total] = await Promise.all([
    prisma.finPushLogV1.findMany({
      where,
      skip,
      take,
      orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }]
    }),
    prisma.finPushLogV1.count({ where })
  ]);
  return { rows, total, page: Number(opts.page) || 1, pageSize: take };
};

/** 未读失败推送数（后台首页红点） */
const failedCount = async () => {
  try {
    return await prisma.finPushLogV1.count({ where: { status: 'failed' } });
  } catch (e) {
    return 0;
  }
};

module.exports = {
  BACKOFF_MS,
  LEVEL_RANK,
  deliver,
  notifyAlert,
  retryPending,
  retryOne,
  listLogs,
  failedCount,
  getAlertRecipients,
  levelAllowed,
  minLevelOf,
  maxRetryOf
};
