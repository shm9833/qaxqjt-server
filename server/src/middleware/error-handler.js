'use strict';

/**
 * src/middleware/error-handler.js —— 全局错误兜底
 * 把 Prisma/JWT/Joi/业务异常统一序列化为前端可消费的 JSON
 */
const { fail } = require('../utils/response');
const logger = require('../utils/logger');
const { isDev } = require('../config');

// 统一错误码表（前端按 code 做 i18n / 分支）
const ERROR_MAP = {
  VALIDATION_ERROR: { code: 'VALIDATION_ERROR', status: 400 },
  UNAUTHORIZED: { code: 'UNAUTHORIZED', status: 401 },
  FORBIDDEN: { code: 'FORBIDDEN', status: 403 },
  NOT_FOUND: { code: 'NOT_FOUND', status: 404 },
  CONFLICT: { code: 'CONFLICT', status: 409 },
  UNPROCESSABLE: { code: 'UNPROCESSABLE', status: 422 },
  RATE_LIMITED: { code: 'RATE_LIMITED', status: 429 },
  CAPTCHA_INVALID: { code: 'CAPTCHA_INVALID', status: 400 },
  DUPLICATE_PERFORMER: { code: 'DUPLICATE_PERFORMER', status: 400 },
  CAPACITY_EXCEEDED: { code: 'CAPACITY_EXCEEDED', status: 409 },
  INTERNAL: { code: 'INTERNAL_ERROR', status: 500 },

  /* ===== 演出票务 ===== */
  TICKET_EVENT_NOT_FOUND: { code: 'TICKET_EVENT_NOT_FOUND', status: 404 },
  TICKET_SESSION_NOT_FOUND: { code: 'TICKET_SESSION_NOT_FOUND', status: 404 },
  TICKET_VENUE_NOT_FOUND: { code: 'TICKET_VENUE_NOT_FOUND', status: 404 },
  TICKET_ORDER_NOT_FOUND: { code: 'TICKET_ORDER_NOT_FOUND', status: 404 },
  TICKET_NOT_FOUND: { code: 'TICKET_NOT_FOUND', status: 404 },
  TICKET_ORDER_FORBIDDEN: { code: 'TICKET_ORDER_FORBIDDEN', status: 403 },
  TICKET_SEAT_TAKEN: { code: 'TICKET_SEAT_TAKEN', status: 409 },
  TICKET_HOLD_EXPIRED: { code: 'TICKET_HOLD_EXPIRED', status: 409 },
  TICKET_STOCK_NOT_ENOUGH: { code: 'TICKET_STOCK_NOT_ENOUGH', status: 409 },
  TICKET_ID_DUPLICATED: { code: 'TICKET_ID_DUPLICATED', status: 409 },
  TICKET_ALREADY_USED: { code: 'TICKET_ALREADY_USED', status: 409 },
  TICKET_ORDER_PAID: { code: 'TICKET_ORDER_PAID', status: 409 },
  TICKET_REFUND_NOT_ALLOWED: { code: 'TICKET_REFUND_NOT_ALLOWED', status: 409 },
  TICKET_REFUND_CONFLICT: { code: 'TICKET_REFUND_CONFLICT', status: 409 },
  TICKET_REFUND_REASON_REQUIRED: { code: 'TICKET_REFUND_REASON_REQUIRED', status: 400 },
  TICKET_REFUND_NOT_FOUND: { code: 'TICKET_REFUND_NOT_FOUND', status: 404 },
  SPLIT_SCHEME_NOT_FOUND: { code: 'SPLIT_SCHEME_NOT_FOUND', status: 404 },
  SPLIT_SCHEME_STATUS: { code: 'SPLIT_SCHEME_STATUS', status: 409 },
  SPLIT_RATIO_INVALID: { code: 'SPLIT_RATIO_INVALID', status: 400 },
  SPLIT_SCHEME_NAME_INVALID: { code: 'SPLIT_SCHEME_NAME_INVALID', status: 400 },
  WX_SUBSCRIBE_NOT_CONFIGURED: { code: 'WX_SUBSCRIBE_NOT_CONFIGURED', status: 400 },
  WX_SUBSCRIBE_TOKEN_FAILED: { code: 'WX_SUBSCRIBE_TOKEN_FAILED', status: 502 },
  WX_SUBSCRIBE_SCENE_INVALID: { code: 'WX_SUBSCRIBE_SCENE_INVALID', status: 400 },
  TICKET_ORDER_STATUS: { code: 'TICKET_ORDER_STATUS', status: 400 },
  TICKET_SESSION_CLOSED: { code: 'TICKET_SESSION_CLOSED', status: 400 },
  TICKET_SALES_ENDED: { code: 'TICKET_SALES_ENDED', status: 400 },
  TICKET_SEAT_EMPTY: { code: 'TICKET_SEAT_EMPTY', status: 400 },
  TICKET_SEAT_LIMIT: { code: 'TICKET_SEAT_LIMIT', status: 400 },
  TICKET_SEAT_NOT_FOUND: { code: 'TICKET_SEAT_NOT_FOUND', status: 400 },
  TICKET_TYPE_INVALID: { code: 'TICKET_TYPE_INVALID', status: 400 },
  TICKET_TYPE_STOPPED: { code: 'TICKET_TYPE_STOPPED', status: 400 },
  TICKET_TYPE_LIMIT: { code: 'TICKET_TYPE_LIMIT', status: 400 },
  TICKET_TYPE_EMPTY: { code: 'TICKET_TYPE_EMPTY', status: 400 },
  TICKET_LAYOUT_EMPTY: { code: 'TICKET_LAYOUT_EMPTY', status: 400 },
  TICKET_NAME_INVALID: { code: 'TICKET_NAME_INVALID', status: 400 },
  TICKET_PHONE_INVALID: { code: 'TICKET_PHONE_INVALID', status: 400 },
  TICKET_ID_REQUIRED: { code: 'TICKET_ID_REQUIRED', status: 400 },
  TICKET_EVENT_TYPE: { code: 'TICKET_EVENT_TYPE', status: 400 },
  TICKET_EVENT_STATUS: { code: 'TICKET_EVENT_STATUS', status: 400 },
  TICKET_SESSION_TIME: { code: 'TICKET_SESSION_TIME', status: 400 },
  TICKET_SESSION_STATUS: { code: 'TICKET_SESSION_STATUS', status: 400 },
  TICKET_VENUE_INVALID: { code: 'TICKET_VENUE_INVALID', status: 400 },
  TICKET_PERIOD_INVALID: { code: 'TICKET_PERIOD_INVALID', status: 400 },
  TICKET_QR_INVALID: { code: 'TICKET_QR_INVALID', status: 400 },
  TICKET_QR_EXPIRED: { code: 'TICKET_QR_EXPIRED', status: 400 },
  TICKET_INVALID_STATUS: { code: 'TICKET_INVALID_STATUS', status: 400 },
  TICKET_SESSION_ENDED: { code: 'TICKET_SESSION_ENDED', status: 400 },
  TICKET_ORDER_FREE: { code: 'TICKET_ORDER_FREE', status: 400 },
  TICKET_EVENT_TITLE: { code: 'TICKET_EVENT_TITLE', status: 400 },
  TICKET_TYPE_NOT_FOUND: { code: 'TICKET_TYPE_NOT_FOUND', status: 400 },
  TICKET_TYPE_NAME: { code: 'TICKET_TYPE_NAME', status: 400 },
  TICKET_TYPE_PRICE: { code: 'TICKET_TYPE_PRICE', status: 400 },
  TICKET_TYPE_INVENTORY: { code: 'TICKET_TYPE_INVENTORY', status: 409 },
  TICKET_AREA_CODE: { code: 'TICKET_AREA_CODE', status: 400 },
  TICKET_AREA_NOT_FOUND: { code: 'TICKET_AREA_NOT_FOUND', status: 400 },
  TICKET_PRICING_EMPTY: { code: 'TICKET_PRICING_EMPTY', status: 400 },
  TICKET_PAY_NOT_READY: { code: 'TICKET_PAY_NOT_READY', status: 503 },

  /* ===== 小程序登录 / 微信侧错误 ===== */
  WX_LOGIN_FAILED: { code: 'WX_LOGIN_FAILED', status: 400 },
  WX_USER_DISABLED: { code: 'WX_USER_DISABLED', status: 403 },
  WXPAY_NOT_CONFIGURED: { code: 'WXPAY_NOT_CONFIGURED', status: 503 },
  WX_MP_NOT_CONFIGURED: { code: 'WX_MP_NOT_CONFIGURED', status: 503 },
  WX_OAUTH_FAILED: { code: 'WX_OAUTH_FAILED', status: 400 },
  WX_OAUTH_STATE_INVALID: { code: 'WX_OAUTH_STATE_INVALID', status: 400 },
  WX_OAUTH_REDIRECT_INVALID: { code: 'WX_OAUTH_REDIRECT_INVALID', status: 400 },
  WX_TOKEN_FAILED: { code: 'WX_TOKEN_FAILED', status: 502 },
  WX_PHONE_FAILED: { code: 'WX_PHONE_FAILED', status: 502 },
  WX_SESSION_KEY_MISSING: { code: 'WX_SESSION_KEY_MISSING', status: 401 },
  WX_PHONE_DECRYPT_FAILED: { code: 'WX_PHONE_DECRYPT_FAILED', status: 400 },

  /* ===== 通用入站消息 ===== */
  INBOUND_NOT_FOUND: { code: 'INBOUND_NOT_FOUND', status: 404 },
  INBOUND_STATUS_CONFLICT: { code: 'INBOUND_STATUS_CONFLICT', status: 409 },
  INBOUND_TYPE_UNSUPPORTED: { code: 'INBOUND_TYPE_UNSUPPORTED', status: 422 },
  INBOUND_RAW_BODY_MISSING: { code: 'INBOUND_RAW_BODY_MISSING', status: 400 },
  INBOUND_SIGNATURE_INVALID: { code: 'INBOUND_SIGNATURE_INVALID', status: 401 },
  INBOUND_TIMESTAMP_INVALID: { code: 'INBOUND_TIMESTAMP_INVALID', status: 401 },
  INBOUND_REPLAY: { code: 'INBOUND_REPLAY', status: 409 },
  INBOUND_HMAC_DISABLED: { code: 'INBOUND_HMAC_DISABLED', status: 503 },

  /* ===== 抽奖转盘两阶段流程 ===== */
  DRAW_IN_PROGRESS: { code: 'DRAW_IN_PROGRESS', status: 409 },
  DRAW_FLOW_REQUIRED: { code: 'DRAW_FLOW_REQUIRED', status: 400 },
  DRAW_NOT_FINISHED: { code: 'DRAW_NOT_FINISHED', status: 409 },
  DRAW_EXPIRED: { code: 'DRAW_EXPIRED', status: 409 },
  IDEMPOTENCY_CONFLICT: { code: 'IDEMPOTENCY_CONFLICT', status: 409 },
  LOTTERY_CLOSED: { code: 'LOTTERY_CLOSED', status: 403 },

  /* ===== 档期占用 ===== */
  SLOT_OCCUPIED: { code: 'SLOT_OCCUPIED', status: 409 }
};

class BusinessError extends Error {
  constructor(key, message, detail = undefined) {
    super(message || key);
    this.key = key;
    this.detail = detail;
  }
}

const errorHandler = () => async (ctx, next) => {
  try {
    await next();
    if (ctx.status === 404 && !ctx.body) {
      fail(ctx, ERROR_MAP.NOT_FOUND.code, `路由不存在 ${ctx.method} ${ctx.path}`, undefined, 404);
    }
  } catch (err) {
    // koa-jwt 401
    if (err.status === 401 || err.name === 'UnauthorizedError') {
      return fail(
        ctx,
        ERROR_MAP.UNAUTHORIZED.code,
        err.message || '未登录或 token 已失效',
        isDev ? err.stack : undefined,
        401
      );
    }
    // Joi 校验
    if (err && err.isJoi === true && err.name === 'ValidationError') {
      const fields = (err.details || []).map(d => ({ field: d.path.join('.'), message: d.message }));
      return fail(ctx, ERROR_MAP.VALIDATION_ERROR.code, '参数校验失败', fields, 400);
    }
    // Prisma 已知错误
    if (err && err.code && String(err.code).startsWith('P')) {
      if (err.code === 'P2002') {
        const target = (err.meta && err.meta.target) || 'unique';
        return fail(
          ctx,
          ERROR_MAP.CONFLICT.code,
          `唯一约束冲突：${Array.isArray(target) ? target.join(',') : target}`,
          isDev ? err.message : undefined,
          409
        );
      }
      if (err.code === 'P2025') {
        return fail(ctx, ERROR_MAP.NOT_FOUND.code, '记录不存在或已删除', isDev ? err.message : undefined, 404);
      }
      if (err.code === 'P2003') {
        return fail(
          ctx,
          ERROR_MAP.UNPROCESSABLE.code,
          '外键关联不存在（parent 未创建）',
          isDev ? err.message : undefined,
          422
        );
      }
    }
    // 业务显式抛出
    if (err instanceof BusinessError) {
      const m = ERROR_MAP[err.key] || ERROR_MAP.INTERNAL;
      return fail(ctx, m.code, err.message, err.detail, m.status);
    }
    // 未知 500
    logger.error({ err, path: ctx.path, method: ctx.method }, 'Unhandled error');
    fail(
      ctx,
      ERROR_MAP.INTERNAL.code,
      isDev ? err.message : '服务器内部错误，请联系管理员',
      isDev ? err.stack : undefined,
      500
    );
  }
};

module.exports = { errorHandler, BusinessError, ERROR_MAP };
