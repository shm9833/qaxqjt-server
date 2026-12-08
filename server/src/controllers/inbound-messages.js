'use strict';

/**
 * src/controllers/inbound-messages.js —— 通用入站消息管理
 * 身份来自后台 JWT（requireRole 注入 ctx.state.user）。
 * 路径：/v1/admin/inbound-messages
 */
const { success, created, parsePage, pagedSuccess } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');
const inbound = require('../services/inbound-message');
const { verifySignature } = require('../services/inbound-message/hmac');

function _safeParse(text) {
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch (_) {
    return text;
  }
}

function _summary(row) {
  return {
    id: row.id,
    type: row.type,
    source: row.source,
    status: row.status,
    dedupeKey: row.dedupeKey,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    errorCode: row.errorCode,
    lastError: row.lastError,
    nextRunAt: row.nextRunAt,
    finishedAt: row.finishedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function _detail(row) {
  return {
    ..._summary(row),
    payload: _safeParse(row.payloadJson),
    result: _safeParse(row.resultJson)
  };
}

/** POST /v1/admin/inbound-messages */
const receive = async ctx => {
  const b = ctx.request.body || {};
  const result = await inbound.intake({
    type: b.type,
    payload: b.payload,
    dedupeKey: b.dedupeKey,
    source: b.source,
    maxAttempts: b.maxAttempts,
    actor: ctx.state.user ? ctx.state.user.username : null
  });
  if (result.duplicated) {
    return success(ctx, _summary(result.record), { duplicated: true });
  }
  return created(ctx, _summary(result.record));
};

/** GET /v1/admin/inbound-messages */
const list = async ctx => {
  const { page, pageSize } = parsePage(ctx.query);
  const { rows, total } = await inbound.listMessages({
    status: ctx.query.status,
    type: ctx.query.type,
    source: ctx.query.source,
    page,
    pageSize
  });
  return pagedSuccess(ctx, rows.map(_summary), total, page, pageSize);
};

/** GET /v1/admin/inbound-messages/stats */
const stats = async ctx => success(ctx, await inbound.stats());

/** GET /v1/admin/inbound-messages/:id */
const detail = async ctx => {
  const row = await inbound.getMessage(ctx.params.id);
  if (!row) {
    throw new BusinessError('INBOUND_NOT_FOUND', '消息不存在');
  }
  return success(ctx, _detail(row));
};

/** POST /v1/admin/inbound-messages/:id/retry */
const retry = async ctx => {
  const updated = await inbound.manualRetry(ctx.params.id, ctx.state.user ? ctx.state.user.username : null);
  return success(ctx, _summary(updated));
};

/**
 * POST /v1/inbound/events —— 外部系统入口（HMAC 签名，不走后台 JWT）
 * 请求头：x-inbound-key / x-inbound-timestamp / x-inbound-nonce / x-inbound-signature
 */
const receiveSigned = async ctx => {
  const raw = ctx.request.rawBody;
  if (typeof raw !== 'string' || !raw.length) {
    throw new BusinessError('INBOUND_RAW_BODY_MISSING', '缺少原始请求体，无法验签');
  }
  const keyId = ctx.get('x-inbound-key');
  verifySignature({
    keyId,
    timestamp: ctx.get('x-inbound-timestamp'),
    nonce: ctx.get('x-inbound-nonce'),
    signature: ctx.get('x-inbound-signature'),
    rawBody: raw
  });

  const b = ctx.request.body || {};
  const source = String(b.source || ctx.get('x-inbound-source') || 'external').slice(0, 40);
  // 兼容第三方报文：event_type + data + event_id
  const type = b.type || b.event_type;
  const base = b.payload !== undefined ? b.payload : b.data;
  let payload = base;
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const eid = b.event_id || b.eventId;
    if (eid && !payload.eventId) {
      payload = { ...payload, eventId: String(eid) };
    }
  }
  let dedupeKey = b.dedupeKey;
  if (!dedupeKey && payload && typeof payload.eventId === 'string' && payload.eventId.trim()) {
    dedupeKey = `${source}:${payload.eventId.trim()}`;
  }

  const result = await inbound.intake({
    type,
    payload,
    dedupeKey,
    source,
    maxAttempts: b.maxAttempts,
    actor: 'hmac:' + (keyId || 'default')
  });
  if (result.duplicated) {
    return success(ctx, _summary(result.record), { duplicated: true });
  }
  return created(ctx, _summary(result.record));
};

module.exports = { receive, receiveSigned, list, stats, detail, retry };
