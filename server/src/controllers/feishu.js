'use strict';

/**
 * src/controllers/feishu.js —— 飞书消息中心（后台）
 * ---------------------------------------------------------------------------
 * 端点：
 *   GET  /v1/feishu/config          读取配置（Webhook 脱敏）+ 目标群 + 模板
 *   PUT  /v1/feishu/config          保存 Webhook / 签名密钥
 *   PUT  /v1/feishu/targets         保存目标群列表
 *   POST /v1/feishu/test            发一条测试消息（验证 Webhook + 签名）
 *   GET  /v1/feishu/templates       内置模板
 *   POST /v1/feishu/messages        发送（可扇出多目标）
 *   GET  /v1/feishu/messages        消息记录（追踪）
 *   GET  /v1/feishu/messages/stats  统计（成功率 / 今日失败）
 *   POST /v1/feishu/messages/:id/retry 失败重试
 */

const { success } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');
const runtimeConfig = require('../services/runtime-config');
const notifier = require('../services/finance-notifier');
const center = require('../services/feishu-center');

/** 从模板 title/body 中提取占位变量名（供后台提示可填字段） */
const varsOf = t => {
  const s = String((t && t.title) || '') + ' ' + String((t && t.body) || '');
  const set = new Set();
  const re = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
  let m;
  while ((m = re.exec(s))) set.add(m[1]);
  return [...set];
};

/** 内置模板的统一对外形状 */
const templateList = () =>
  Object.keys(center.TEMPLATES).map(k => ({
    key: k,
    name: center.TEMPLATES[k].name,
    title: center.TEMPLATES[k].title,
    body: center.TEMPLATES[k].body,
    vars: varsOf(center.TEMPLATES[k])
  }));

const configGet = async ctx => {
  const webhook = String(notifier.feishuWebhookOf() || '');
  const secret = String(notifier.feishuSecretOf() || '');
  const [targets, st] = await Promise.all([center.listTargets(), center.stats()]);
  // 签名体检：让业务方在「点发送之前」就看到配没配对，
  // 而不是失败后去猜「是不是服务器时间不对」。
  const sign = notifier.feishuSignState();
  return success(ctx, {
    webhook: center.maskWebhook(webhook),
    configured: Boolean(webhook),
    hasSecret: Boolean(secret),
    signState: sign,
    // 密钥明显填错（填成 Webhook / 与 Webhook 同串）时前端直接提示重填
    secretInvalid: sign.state === 'invalid' || sign.state === 'same_as_webhook',
    targets: targets.map(t => Object.assign({}, t, { webhook: center.maskWebhook(t.webhook) })),
    templates: templateList(),
    stats: st,
    configLocation: '本页「① Webhook 与签名」；目标群在「② 分发目标」',
    secretLocation: '飞书群 → 群设置 → 群机器人 → 该机器人 → 安全设置 → 签名校验'
  });
};

const configSave = async ctx => {
  const b = ctx.request.body || {};
  const items = [];
  if (b.webhook !== undefined) items.push({ key: 'FINANCE_FEISHU_WEBHOOK', value: String(b.webhook || '').trim() });
  if (b.secret !== undefined) items.push({ key: 'FINANCE_FEISHU_SECRET', value: String(b.secret || '').trim() });
  if (b.clearSecret) items.push({ key: 'FINANCE_FEISHU_SECRET', value: '' });
  if (!items.length) throw new BusinessError('VALIDATION_ERROR', '没有需要保存的配置项');

  const webhookItem = items.find(i => i.key === 'FINANCE_FEISHU_WEBHOOK');
  const secretItem = items.find(i => i.key === 'FINANCE_FEISHU_SECRET');

  if (webhookItem && webhookItem.value && !/^https:\/\/open\.feishu\.cn\//.test(webhookItem.value)) {
    throw new BusinessError('VALIDATION_ERROR', '飞书 Webhook 应形如 https://open.feishu.cn/open-apis/bot/v2/hook/xxx');
  }

  // 密钥形态强校验：这里最常见的误操作是把 Webhook 整条粘进密钥框。
  // 一旦放过去，后面每次发送都会用 URL 当 HMAC key 算出假签名，
  // 飞书回 “sign match fail or timestamp is not within one hour”，极难自查 —— 必须在入口拦住。
  if (secretItem && secretItem.value) {
    const shape = notifier.secretShape(secretItem.value);
    if (!shape.ok) {
      throw new BusinessError('VALIDATION_ERROR', `签名密钥格式不对：${shape.reason}。${notifier.FEISHU_SIGN_HINT}`);
    }
    const effectiveWebhook = (webhookItem && webhookItem.value) || String(notifier.feishuWebhookOf() || '');
    if (effectiveWebhook && effectiveWebhook === secretItem.value) {
      throw new BusinessError(
        'VALIDATION_ERROR',
        `签名密钥不能与 Webhook 完全相同（这是把它误当成密钥了）。${notifier.FEISHU_SIGN_HINT}`
      );
    }
    if (secretItem.value.length > 128) {
      throw new BusinessError(
        'VALIDATION_ERROR',
        '签名密钥长度异常（超过 128 字符），请确认复制的是「签名校验」的 Secret，而不是别的内容'
      );
    }
  }

  await runtimeConfig.saveBatch(items, ctx.state.user?.sub || 'system');
  await audit({
    ctx,
    module: 'feishu',
    action: 'FEISHU_CONFIG_UPDATE',
    detail: { keys: items.map(i => i.key) }
  });
  return success(ctx, { saved: items.map(i => i.key), signState: notifier.feishuSignState() });
};

const targetsSave = async ctx => {
  const b = ctx.request.body || {};
  const list = await center.saveTargets(b.targets, ctx.state.user?.sub || 'system');
  await audit({ ctx, module: 'feishu', action: 'FEISHU_TARGETS_UPDATE', detail: { count: list.length } });
  return success(ctx, {
    targets: (await center.listTargets()).map(t => Object.assign({}, t, { webhook: center.maskWebhook(t.webhook) }))
  });
};

const testSend = async ctx => {
  const actor = ctx.state.user?.sub || 'system';
  const r = await center.send({
    template: 'notice',
    vars: {
      content: '这是一条来自后台「飞书消息中心」的连通性测试消息。收到即表示 Webhook 与签名配置正确。',
      actor: ctx.state.user?.name || actor
    },
    bizType: 'test',
    bizRef: `test_${Date.now()}`,
    actor
  });
  await audit({ ctx, module: 'feishu', action: 'FEISHU_TEST_SEND', detail: { ok: r.ok } });
  return success(ctx, r);
};

const templates = async ctx => success(ctx, templateList());

const sendMessage = async ctx => {
  const b = ctx.request.body || {};
  const actor = ctx.state.user?.sub || 'system';
  const r = await center.send({
    template: b.template,
    title: b.title,
    content: b.content,
    vars: b.vars,
    targetIds: b.targetIds,
    bizType: b.bizType || 'manual',
    bizRef: b.bizRef || `manual_${Date.now()}`,
    actor
  });
  await audit({ ctx, module: 'feishu', action: 'FEISHU_SEND', detail: { ok: r.ok, targets: r.results.length } });
  return success(ctx, r);
};

const listMessages = async ctx => {
  const r = await center.list({
    page: ctx.query.page,
    pageSize: ctx.query.pageSize,
    status: ctx.query.status,
    bizType: ctx.query.bizType,
    keyword: ctx.query.keyword
  });
  return success(ctx, r.rows, {
    page: Number(ctx.query.page) || 1,
    pageSize: Number(ctx.query.pageSize) || 20,
    total: r.total,
    pageCount: Math.ceil(r.total / (Number(ctx.query.pageSize) || 20))
  });
};

const stats = async ctx => success(ctx, await center.stats());

const retryMessage = async ctx => {
  const r = await center.retry(ctx.params.id, ctx.state.user?.sub || 'system');
  await audit({ ctx, module: 'feishu', action: 'FEISHU_RETRY', targetId: ctx.params.id, detail: { ok: r.ok } });
  return success(ctx, r);
};

module.exports = {
  configGet,
  configSave,
  targetsSave,
  testSend,
  templates,
  sendMessage,
  listMessages,
  stats,
  retryMessage
};
