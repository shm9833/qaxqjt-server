'use strict';

/**
 * src/controllers/realtime.js —— 实时版本公开接口
 *
 * GET /v1/realtime/version?since=N  轻量轮询兜底
 * GET /v1/realtime/snapshot        全量域版本快照
 * 两个接口都必须禁用缓存，否则 1 秒同步无从谈起。
 */
const realtime = require('../services/realtime');
const { audit } = require('../services/audit-service');
const { success } = require('../utils/response');

function noStore(ctx) {
  ctx.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  ctx.set('Pragma', 'no-cache');
  ctx.set('Expires', '0');
}

async function version(ctx) {
  noStore(ctx);
  success(ctx, await realtime.versionPayload(ctx.query.since));
}

async function snapshot(ctx) {
  noStore(ctx);
  const domains = await realtime.readVersions();
  success(ctx, {
    domains,
    maxVersion: Object.values(domains).reduce((max, value) => (value > max ? value : max), 0),
    serverTs: Date.now()
  });
}

module.exports = { version, snapshot, status, rebroadcast };

/** 后台：查看各域当前版本与发布时间线索 */
async function status(ctx) {
  noStore(ctx);
  const domains = await realtime.readVersions();
  success(ctx, {
    domains,
    maxVersion: Object.values(domains).reduce((max, value) => (value > max ? value : max), 0),
    wsPort: Number(process.env.REALTIME_WS_PORT || 3002),
    serverTs: Date.now()
  });
}

/**
 * 后台：手动重播（强制三端重新校准）
 * 仅推进版本号并广播，不修改业务数据；用于客户端缓存异常时的自愈。
 */
async function rebroadcast(ctx) {
  noStore(ctx);
  const events = realtime.bumpMany(realtime.DOMAINS, { reason: 'manual_rebroadcast' });
  try {
    await audit({
      ctx,
      module: 'realtime',
      action: 'REALTIME_REBROADCAST',
      detail: { domains: realtime.DOMAINS, count: events.length }
    });
  } catch (_) {
    // 审计失败不影响广播
  }
  success(ctx, {
    domains: await realtime.readVersions(),
    rebroadcast: events.length,
    serverTs: Date.now()
  });
}
