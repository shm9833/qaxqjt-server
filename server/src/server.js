'use strict';

/**
 * src/server.js —— 启动入口
 *   本机：npm run dev  (nodemon + dotenv/config)
 *   容器：node -r dotenv/config src/server.js
 *   PM2：  pm2-runtime start ecosystem.config.js
 */
// 必须在 require('./app') 之前：以 .env 为唯一权威，覆盖 PM2 守护进程缓存/系统环境变量里的旧值
// （背景：pm2 restart 不带 --update-env 时沿用旧进程环境，dotenv 默认又不覆盖 process.env，
//   曾导致 .env 中轮换的 JWT 密钥/CORS 白名单不生效）
// 桌面版：QAXQJT_ENV_FILE 指向数据目录内的空占位文件，阻断安装包内任何 .env 覆盖本地配置
require('dotenv').config({ override: true, path: process.env.QAXQJT_ENV_FILE || undefined });

const app = require('./app');
const { env, nowMs } = require('./config');
const logger = require('./utils/logger');
const securityConfig = require('./services/security-config');
const captchaService = require('./services/captcha-service');
const { startMailPoller } = require('./services/software-customer-flow');
const { startSelfOrderWorker, stopSelfOrderWorker } = require('./services/self-order-service');
const { startTicketExpiryWorker, stopTicketExpiryWorker } = require('./services/ticket-service');
const { startReminderWorker, stopReminderWorker } = require('./services/wx-subscribe');
const {
  startRetryWorker: startNotifyRetryWorker,
  stopRetryWorker: stopNotifyRetryWorker
} = require('./services/notify');
const { startWorker: startInboundWorker, stopWorker: stopInboundWorker } = require('./services/inbound-message/worker');
const { startWorker: startRetentionWorker, stopWorker: stopRetentionWorker } = require('./services/data-retention');
const { startCallbackWorker, stopCallbackWorker } = require('./services/callback-worker');
const { startLotteryOpenWorker, stopLotteryOpenWorker } = require('./services/lottery/open-control');
const { startWorker: startWxUserSyncWorker, stopWorker: stopWxUserSyncWorker } = require('./services/wx-user-sync');
const {
  startTimeoutWorker: startApprovalTimeoutWorker,
  stopTimeoutWorker: stopApprovalTimeoutWorker
} = require('./services/approval-engine');
const runtimeConfig = require('./services/runtime-config');
const realtime = require('./services/realtime');
const realtimeGateway = require('./realtime/gateway');
const financeWorker = require('./services/finance-worker');

const PORT = Number(process.env.APP_PORT || env.APP_PORT || 3001);
const HOST = process.env.APP_HOST || '0.0.0.0';

const shutdown = async signal => {
  logger.warn({ signal }, '开始优雅关闭...');
  securityConfig.stopSecurityConfigPoller();
  stopSelfOrderWorker();
  stopTicketExpiryWorker();
  stopReminderWorker();
  stopNotifyRetryWorker();
  stopCallbackWorker();
  stopLotteryOpenWorker();
  stopApprovalTimeoutWorker();
  stopWxUserSyncWorker();
  stopRetentionWorker();
  financeWorker.stop();
  await stopInboundWorker({ timeoutMs: 5000 });
  realtimeGateway.stop();
  const prisma = require('./utils/prisma');
  try {
    await prisma.$disconnect();
  } catch (_) {}
  server.close(() => {
    logger.info({ signal }, 'HTTP 服务已停止');
    process.exit(0);
  });
  setTimeout(() => {
    logger.error({ signal }, '强制关闭超时，退出');
    process.exit(1);
  }, 9000).unref?.();
};

const server = app.listen(PORT, HOST, async () => {
  // 运行时配置（settings 表覆盖 .env）：必须在邮件轮询/自助订单任务启动前加载
  try {
    await runtimeConfig.reload();
    logger.info({ total: runtimeConfig.describe().total }, '运行时配置已加载（后台可改、保存即生效）');
  } catch (err) {
    logger.error({ err: err.message }, '运行时配置加载失败，使用 .env 默认值');
  }
  // 启动安全配置热加载 + 清理过期验证码
  securityConfig.startSecurityConfigPoller();
  captchaService.cleanupExpired().catch(() => {});
  // 软件购买客户：机器码邮箱轮询（SOFTWARE_MAIL_POLL_ENABLED=true 时生效）
  startMailPoller();
  // 客户自助下单：主动查单 / 发码发信重试 / 超时关单（SOFTWARE_SELF_ORDER_WORKER_ENABLED=true 时生效）
  startSelfOrderWorker();
  // 演出票务：超时锁座 / 超时未支付订单兜底回收（每分钟）
  startTicketExpiryWorker();
  // 小程序订阅消息：开演前提醒扫描（默认每 5 分钟；模板未配置时内部自动跳过）
  startReminderWorker();
  // 数据归档清理：作废预约/订单到期物理删除（保留天数与扫描间隔来自配置中心）
  startRetentionWorker();
  // 消息中心：微信渠道投递重试（每 60 秒扫描，失败按 1/5/30 分钟退避，3 次置 dead）
  startNotifyRetryWorker();
  // 通用入站消息：DB 轮询 + 有限并发（默认 5 秒一轮、并发 3、单轮 10 条）
  if (env.INBOUND_WORKER_ENABLED) {
    startInboundWorker({
      intervalMs: env.INBOUND_WORKER_INTERVAL_MS,
      concurrency: env.INBOUND_WORKER_CONCURRENCY,
      batchSize: env.INBOUND_WORKER_BATCH_SIZE,
      staleMs: env.INBOUND_STALE_MS
    });
  }
  // 预约回访：30 分钟时限扫描（临期提醒 + 超时升级，每 60 秒）
  startCallbackWorker();
  // 抽奖开放状态：每日零点自动判定（固定开放日 + 自由开放；手动开关优先）+ 启动补判
  startLotteryOpenWorker();
  // 财务：账实差异巡检 + 分账结算逾期扫描 + 月度报表生成与推送（默认每 30 分钟一轮）
  financeWorker.start();
  // 审批节点超时：按节点 timeout 执行提醒/自动通过/自动驳回/升级（每 60 秒）
  startApprovalTimeoutWorker();
  // 小程序用户双端同步：恢复中断任务 + 每秒消费任务队列（失败退避重试）
  startWxUserSyncWorker();
  // 实时同步：恢复域版本号并启动 WebSocket 网关（默认 127.0.0.1:3002/ws）
  // PM2 cluster 下仅 0 号 worker 持有 WS 端口；其余 worker 的变更通过 DB 版本号 + 客户端 1s 轮询兜底
  try {
    await realtime.load();
    const wsOwner = !process.env.NODE_APP_INSTANCE || process.env.NODE_APP_INSTANCE === '0';
    if (wsOwner) {
      realtimeGateway.start();
    }
  } catch (err) {
    logger.error({ err: err.message }, '[realtime] 网关启动失败，前端将降级为版本轮询');
  }
  logger.info(
    {
      port: PORT,
      env: env.NODE_ENV,
      version: env.APP_VERSION,
      ts: nowMs()
    },
    `秦安县秦剧团文化演出有限公司云端预约 API 已启动 -> http://127.0.0.1:${PORT}/v1/healthz`
  );
});

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

process.on('unhandledRejection', reason => {
  logger.error({ err: reason }, 'UnhandledRejection');
});
process.on('uncaughtException', err => {
  logger.error({ err }, 'UncaughtException');
  process.exit(1);
});

module.exports = server;
