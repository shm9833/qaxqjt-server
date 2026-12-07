'use strict';
/**
 * 安全中间件装配入口
 * 挂载顺序（在 app.js 中位于 body 解析之后、jwtAuth 之前）：
 *   1) rateLimit       —— 先掐洪水，成本最低
 *   2) intrusion       —— 特征匹配 + 采集 + 断连
 *   3) signature       —— 仅敏感写操作，HMAC + nonce
 */
const {
  intrusionMiddleware,
  getStats: intrusionStats,
  pruneBlacklist,
  unblockIp,
  isIpBlocked
} = require('./intrusion');
const { signatureMiddleware, purgeExpiredNonces } = require('./signature');
const { rateLimit, startCleanup, stopCleanup, stats: rateStats, reset: rateReset } = require('./ratelimit');
const riskConfig = require('./risk-config');
const stepup = require('./stepup');
const sink = require('./sink');

function mount(app, options = {}) {
  const enabled = options.enabled !== false && process.env.SECURITY_MW_DISABLED !== '1';

  if (!enabled) {
    // 断电开关：便于线上应急（例如误杀导致全线断连）
    return { mounted: false, reason: 'SECURITY_MW_DISABLED' };
  }

  app.use(rateLimit({}));
  app.use(
    intrusionMiddleware({
      enabled: () => riskConfig.getActive(),
      disabled: process.env.SECURITY_INTRUSION_DISABLED === '1'
    })
  );
  app.use(signatureMiddleware({}));

  return { mounted: true };
}

let timers = [];
function startMaintenance(intervalMs = 60_000) {
  startCleanup(300_000);
  const t1 = setInterval(() => {
    sink.flushFallback(50).catch(() => {});
  }, intervalMs);
  const t2 = setInterval(() => {
    purgeExpiredNonces().catch(() => {});
    stepup.purgeExpired().catch(() => {});
    pruneBlacklist();
  }, 10 * 60_000);
  if (t1.unref) {
    t1.unref();
  }
  if (t2.unref) {
    t2.unref();
  }
  timers = [t1, t2];
}

function stopMaintenance() {
  for (const t of timers) {
    clearInterval(t);
  }
  timers = [];
  stopCleanup();
}

const stats = () => ({
  intrusion: intrusionStats(),
  ratelimit: rateStats(),
  sink: sink.stats()
});

module.exports = {
  mount,
  startMaintenance,
  stopMaintenance,
  stats,
  riskConfig,
  stepup,
  sink,
  unblockIp,
  isIpBlocked,
  rateReset
};
