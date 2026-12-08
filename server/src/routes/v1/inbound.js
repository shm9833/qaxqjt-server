'use strict';

/**
 * 通用入站消息路由（后台鉴权）
 *   POST /v1/admin/inbound-messages
 *   GET  /v1/admin/inbound-messages
 *   GET  /v1/admin/inbound-messages/stats
 *   GET  /v1/admin/inbound-messages/:id
 *   POST /v1/admin/inbound-messages/:id/retry
 */
const { Joi, validate } = require('../../middleware/validate');
const { requireRole } = require('../../middleware/auth');
const ctrl = require('../../controllers/inbound-messages');

const TYPE_RE = /^[a-zA-Z0-9][\w.:-]{0,63}$/;
const STATUS = ['pending', 'processing', 'done', 'failed'];

module.exports = v1 => {
  const guard = requireRole(['super_admin', 'ops', 'director']);

  // 外部系统入口：HMAC 签名鉴权（不走后台 JWT），需在 auth 中间件 publicUrls 中放行
  v1.post('/inbound/events', ctrl.receiveSigned);

  v1.post(
    '/admin/inbound-messages',
    guard,
    validate({
      body: Joi.object({
        type: Joi.string().pattern(TYPE_RE).required(),
        payload: Joi.object().unknown(true).required(),
        dedupeKey: Joi.string().max(128).allow('').optional(),
        source: Joi.string().max(40).allow('').optional(),
        maxAttempts: Joi.number().integer().min(1).max(20).optional()
      })
    }),
    ctrl.receive
  );

  v1.get(
    '/admin/inbound-messages',
    guard,
    validate({
      paginate: true,
      query: Joi.object({
        status: Joi.string()
          .valid(...STATUS)
          .optional(),
        type: Joi.string().max(64).optional(),
        source: Joi.string().max(40).optional()
      })
    }),
    ctrl.list
  );

  // 必须放在 /:id 之前，避免 stats 被当成 id
  v1.get('/admin/inbound-messages/stats', guard, ctrl.stats);
  v1.get('/admin/inbound-messages/:id', guard, ctrl.detail);
  v1.post('/admin/inbound-messages/:id/retry', guard, ctrl.retry);
};
