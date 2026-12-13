'use strict';

/**
 * src/services/feishu-center.js —— 飞书消息中心（统一管理 / 分发 / 追踪）
 * ---------------------------------------------------------------------------
 * 此前飞书只作为「账务告警 / 月报」的内部推送通道，运营侧没有可见的入口：
 *   - 发过什么、发没发成功、失败原因是什么，只能在 push log 里翻，且只有账务业务；
 *   - 想给飞书群发一条运营通知（停演、加班、临时档期变更）无路可走；
 *   - 失败重试要改数据库。
 *
 * 本模块把飞书抽成独立的「消息中心」：
 *   1) 配置：Webhook + 签名密钥 + 启停（复用 runtime-config，保存即生效）
 *   2) 目标：多个群机器人（存在 settings.FEISHU_TARGET_LIST，JSON 数组）
 *   3) 分发：一次发送可扇出到多个目标，每个目标独立落一条追踪记录
 *   4) 追踪：feishu_message_log_v1 记录 msg_type/template/biz_ref/status/attempts/error
 *   5) 重试：失败记录可单条重试（不重复造新记录）
 *
 * 失败语义：飞书自定义机器人 HTTP 恒 200，业务码在 body.code，必须解析（见 finance-notifier）。
 */

const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const notifier = require('./finance-notifier');

const TARGET_SETTINGS_KEY = 'FEISHU_TARGET_LIST';
const RETRY_MAX = 3;

/** 内置模板：运营可直接选，占位符用 {{var}} */
const TEMPLATES = {
  notice: {
    name: '运营通知',
    title: '【秦剧团 · 运营通知】',
    body: '{{content}}\n\n—— {{actor}} · {{time}}'
  },
  schedule_change: {
    name: '档期变更',
    title: '【秦剧团 · 档期变更】',
    body: '剧目：{{title}}\n档期：{{start}} 至 {{end}}\n变更：{{content}}\n经办：{{actor}}'
  },
  cs_todo: {
    name: '客服待办提醒',
    title: '【客服待办】{{category}} · 优先级 {{priority}}',
    body: '访客问题：{{content}}\n来源页面：{{page}}\n受理人：{{assignee}}\n时限：{{due}}'
  },
  cs_overdue: {
    name: '客服待办超时升级',
    title: '【客服待办超时】{{category}}',
    body: '问题：{{content}}\n受理人：{{assignee}}\n应完成：{{due}}\n已超时，请立即处置。'
  },
  finance_alert: {
    name: '账务告警',
    title: '【账务告警 · {{severity}}】',
    body: '{{content}}'
  },
  custom: { name: '自定义正文', title: '', body: '{{content}}' }
};

function _pad(n) {
  return String(n).padStart(2, '0');
}
function _nowText(d) {
  const t = d || new Date();
  return `${t.getFullYear()}-${_pad(t.getMonth() + 1)}-${_pad(t.getDate())} ${_pad(t.getHours())}:${_pad(t.getMinutes())}`;
}

/** 渲染模板：未提供的占位符保留为空串，避免把 {{x}} 原样发到群里 */
function render(templateKey, vars) {
  const tpl = TEMPLATES[templateKey] || TEMPLATES.custom;
  const v = Object.assign({ time: _nowText(new Date()), actor: '运营中心' }, vars || {});
  const fill = s => String(s || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (v[k] == null ? '' : String(v[k])));
  return { title: fill(tpl.title), content: fill(tpl.body) };
}

/** 目标群列表（settings 存储，含主 Webhook） */
async function listTargets() {
  const row = await prisma.setting.findUnique({ where: { key: TARGET_SETTINGS_KEY } });
  let arr = [];
  if (row && row.value) {
    try {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed)) arr = parsed;
    } catch (_) {
      arr = [];
    }
  }
  const main = String(notifier.feishuWebhookOf() || '').trim();
  if (main && !arr.some(t => t.webhook === main)) {
    arr.unshift({ id: 'main', name: '默认群（账务配置）', webhook: main, enabled: true, source: 'config' });
  }
  return arr.map(t => ({
    id: String(t.id || ''),
    name: String(t.name || '未命名群'),
    webhook: String(t.webhook || ''),
    enabled: t.enabled !== false,
    source: t.source || 'settings'
  }));
}

async function saveTargets(list, actor) {
  const clean = (Array.isArray(list) ? list : [])
    .map((t, i) => ({
      id: String(t.id || `ft_${i + 1}`),
      name:
        String(t.name || '')
          .trim()
          .slice(0, 40) || `群${i + 1}`,
      webhook: String(t.webhook || '').trim(),
      enabled: t.enabled !== false,
      source: 'settings'
    }))
    .filter(t => /^https?:\/\//.test(t.webhook));
  await prisma.setting.upsert({
    where: { key: TARGET_SETTINGS_KEY },
    create: {
      id: idByCtx('sett', 10, nanoid),
      key: TARGET_SETTINGS_KEY,
      value: JSON.stringify(clean),
      group: 'feishu',
      description: '飞书消息中心 · 目标群机器人列表',
      updatedBy: actor || 'system',
      ts: BigInt(nowMs())
    },
    update: { value: JSON.stringify(clean), updatedBy: actor || 'system', ts: BigInt(nowMs()) }
  });
  return clean;
}

function maskWebhook(url) {
  const s = String(url || '');
  if (!s) return '';
  // 飞书 token 在 URL 末段，必须整体脱敏（套企微 key= 规则会漏）
  const m = /^(https?:\/\/[^/]+\/[^?]*\/)([^/?]+)(.*)$/.exec(s);
  if (!m) return s.slice(0, 8) + '***';
  const token = m[2];
  return m[1] + (token.length <= 6 ? '***' : token.slice(0, 3) + '***' + token.slice(-3)) + m[3];
}

function rowOf(r, withContent) {
  return {
    id: r.id,
    msgType: r.msgType,
    template: r.template,
    title: r.title,
    content: withContent ? r.content : String(r.content || '').slice(0, 120),
    target: maskWebhook(r.target),
    bizType: r.bizType,
    bizRef: r.bizRef,
    status: r.status,
    attempts: r.attempts,
    errorCode: r.errorCode,
    errorMsg: r.errorMsg,
    sentAt: r.sentAt,
    createdBy: r.createdBy,
    createdAt: r.createdAt
  };
}

/**
 * 发送一条消息（可扇出到多个目标）
 * @param {object} opts { title, content, template, vars, targetIds, bizType, bizRef, actor, webhook, secret }
 * @returns {Promise<{ok:boolean, results:Array}>}
 */
async function send(opts = {}) {
  const actor = String(opts.actor || 'system');
  const template = String(opts.template || 'custom');
  const rendered =
    opts.content || opts.title
      ? { title: String(opts.title || ''), content: String(opts.content || '') }
      : render(template, opts.vars || {});
  if (!rendered.content.trim()) {
    const e = new Error('消息正文不能为空');
    e.code = 'VALIDATION_ERROR';
    throw e;
  }

  // 目标解析：显式 webhook > 指定 targetIds > 全部启用目标
  let targets = [];
  if (opts.webhook) {
    targets = [{ id: 'adhoc', name: '临时目标', webhook: String(opts.webhook), enabled: true }];
  } else {
    const all = await listTargets();
    const enabled = all.filter(t => t.enabled);
    const ids = Array.isArray(opts.targetIds) ? opts.targetIds.map(String) : null;
    targets = ids && ids.length ? all.filter(t => ids.includes(t.id)) : enabled;
  }
  if (!targets.length) {
    const e = new Error('飞书 Webhook 未配置：请先在「飞书消息中心 · 群目标」添加至少一个群机器人');
    e.code = 'FEISHU_NOT_CONFIGURED';
    throw e;
  }

  const results = [];
  for (const tgt of targets) {
    const id = idByCtx('fmsg', 12, nanoid);
    const base = {
      id,
      msgType: opts.msgType || 'text',
      template,
      title: rendered.title || null,
      content: rendered.content,
      target: tgt.webhook,
      bizType: opts.bizType || null,
      bizRef: opts.bizRef || null,
      createdBy: actor,
      ts: BigInt(nowMs())
    };
    await prisma.feishuMessageLogV1.create({ data: Object.assign({}, base, { status: 'pending', attempts: 0 }) });

    const r = await notifier.sendFeishu({
      webhook: tgt.webhook,
      secret: opts.secret || undefined,
      title: rendered.title,
      text: rendered.content
    });

    const updated = await prisma.feishuMessageLogV1.update({
      where: { id },
      data: {
        status: r.ok ? 'sent' : 'failed',
        attempts: Number(r.attempts) || 1,
        sentAt: r.ok ? new Date() : null,
        errorCode: r.ok ? null : String(r.code || 'FEISHU_FAILED'),
        errorMsg: r.ok ? null : String(r.error || '飞书推送失败').slice(0, 300),
        ts: BigInt(nowMs())
      }
    });
    results.push({
      target: tgt.name,
      targetMasked: maskWebhook(tgt.webhook),
      ok: !!r.ok,
      id,
      error: r.ok ? null : r.error,
      code: r.ok ? null : r.code,
      // 签名类失败的处置指引（可直接在后台展示），非签名失败为 undefined
      hint: r.ok ? null : r.hint || null,
      signState: r.signState || null,
      bizCode: r.bizCode == null ? null : r.bizCode,
      record: rowOf(updated)
    });
  }
  const first = results[0] || {};
  return {
    ok: results.every(x => x.ok),
    // 汇总层也带上签名状态与指引，前端不必逐条翻查
    signState: first.signState || null,
    hint: results.find(x => x.hint)?.hint || null,
    failedCount: results.filter(x => !x.ok).length,
    results
  };
}

/** 单条重试（沿用原记录，不新建；超过 RETRY_MAX 拒绝） */
async function retry(id, actor) {
  const rec = await prisma.feishuMessageLogV1.findUnique({ where: { id: String(id) } });
  if (!rec) {
    const e = new Error('消息记录不存在');
    e.code = 'NOT_FOUND';
    throw e;
  }
  if (rec.status === 'sent') {
    const e = new Error('该消息已发送成功，无需重试');
    e.code = 'CONFLICT';
    throw e;
  }
  if (rec.attempts >= RETRY_MAX) {
    const e = new Error(`已重试 ${rec.attempts} 次，仍失败；请检查 Webhook 或签名密钥`);
    e.code = 'CONFLICT';
    throw e;
  }
  const r = await notifier.sendFeishu({ webhook: rec.target || undefined, title: rec.title || '', text: rec.content });
  const updated = await prisma.feishuMessageLogV1.update({
    where: { id: rec.id },
    data: {
      status: r.ok ? 'sent' : 'failed',
      attempts: rec.attempts + 1,
      sentAt: r.ok ? new Date() : null,
      errorCode: r.ok ? null : String(r.code || 'FEISHU_FAILED'),
      errorMsg: r.ok ? null : String(r.error || '飞书推送失败').slice(0, 300),
      createdBy: rec.createdBy || actor || 'system',
      ts: BigInt(nowMs())
    }
  });
  return { ok: !!r.ok, error: r.ok ? null : r.error, record: rowOf(updated) };
}

async function list({ page = 1, pageSize = 20, status, bizType, keyword } = {}) {
  const where = {};
  if (status) where.status = String(status);
  if (bizType) where.bizType = String(bizType);
  if (keyword) {
    where.OR = [
      { title: { contains: String(keyword) } },
      { content: { contains: String(keyword) } },
      { bizRef: { contains: String(keyword) } }
    ];
  }
  const take = Math.min(100, Math.max(1, Number(pageSize) || 20));
  const skip = (Math.max(1, Number(page) || 1) - 1) * take;
  const [rows, total] = await Promise.all([
    prisma.feishuMessageLogV1.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.feishuMessageLogV1.count({ where })
  ]);
  return { rows: rows.map(r => rowOf(r)), total };
}

async function stats() {
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const [total, sent, failed, pending, todaySent, todayFailed] = await Promise.all([
    prisma.feishuMessageLogV1.count(),
    prisma.feishuMessageLogV1.count({ where: { status: 'sent' } }),
    prisma.feishuMessageLogV1.count({ where: { status: 'failed' } }),
    prisma.feishuMessageLogV1.count({ where: { status: 'pending' } }),
    prisma.feishuMessageLogV1.count({ where: { status: 'sent', createdAt: { gte: since } } }),
    prisma.feishuMessageLogV1.count({ where: { status: 'failed', createdAt: { gte: since } } })
  ]);
  const rate = total ? Math.round((sent / total) * 1000) / 10 : null;
  return { total, sent, failed, pending, todaySent, todayFailed, successRate: rate };
}

/** 供其它模块调用：业务事件顺带发飞书（失败只记日志，绝不阻断主流程） */
async function notifyQuietly(opts) {
  try {
    return await send(opts);
  } catch (e) {
    return { ok: false, results: [], error: (e && e.message) || String(e) };
  }
}

module.exports = {
  TEMPLATES,
  RETRY_MAX,
  TARGET_SETTINGS_KEY,
  render,
  listTargets,
  saveTargets,
  maskWebhook,
  send,
  retry,
  list,
  stats,
  notifyQuietly
};
