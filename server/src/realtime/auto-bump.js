'use strict';

/**
 * src/realtime/auto-bump.js —— Koa 中间件：写操作成功后推进对应域的实时版本号
 *
 * 生产后端历史悠久、控制器数量多，逐文件插入 bump 风险高；
 * 这里用一层中间件按 URL 前缀映射到实时域，写成功（<400）后统一 bump，
 * 再由 WS 网关广播版本变化。客户端只按版本号重新拉取，幂等安全。
 */
const realtime = require('../services/realtime');

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const RULES = [
  [/^\/v1\/(plays|performers|catalog)\b/, ['catalog']],
  [/^\/v1\/(schedules|sessions)\b/, ['schedule']],
  [/^\/v1\/(content|contents|notices|banners|articles)\b/, ['content']],
  [/^\/v1\/appointments\b/, ['booking', 'schedule']],
  [/^\/v1\/(orders|seats|tickets|self-orders)\b/, ['seat', 'ticket']],
  [/^\/v1\/(settings|config|configs|runtime-config)\b/, ['config', 'content']]
];

module.exports = function autoBump() {
  return async function autoBumpMiddleware(ctx, next) {
    await next();
    if (!MUTATING.has(ctx.method)) {
      return;
    }
    if (ctx.status >= 400) {
      return;
    }
    if (ctx.path.indexOf('/v1/realtime') === 0) {
      return;
    }
    for (const [pattern, domains] of RULES) {
      if (pattern.test(ctx.path)) {
        realtime.bumpMany(domains, { action: ctx.method.toLowerCase(), path: ctx.path });
        return;
      }
    }
  };
};
