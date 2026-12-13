'use strict';

/**
 * src/services/finance-worker.js
 * 财务定时调度器（I-04 巡检 + I-07 报表定期生成与推送 + I-06 结算逾期扫描）
 *
 * 整改前：后端**没有任何报表/巡检类定时任务**——全部 setInterval 都是业务轮询
 *   （实时网关、清理、审批超时、订单过期、抽奖 worker 等），财务侧一片空白。
 *
 * 本 worker 负责三条周期任务：
 *   ① 账实差异巡检（默认每 30 分钟）→ 命中问题产生告警 + 邮件推送
 *   ② 分账结算逾期扫描（每次巡检同批）→ 逾期未付产生告警
 *   ③ 报表定期生成 + 推送（每月 1 日 01:17 生成上月五张报表快照并推送订阅者）
 *
 * 开关：settings 表（group=finance_worker）
 *   FINANCE_WORKER_ENABLED      总开关（1=开，默认开）
 *   FINANCE_AUDIT_INTERVAL_MIN  巡检间隔分钟（默认 30）
 *   FINANCE_REPORT_DAY          月报生成日（每月几号，默认 1）
 *   FINANCE_REPORT_PUSH_HOUR    月报推送时刻-时（默认 1）
 *   FINANCE_REPORT_PUSH_MINUTE  月报推送时刻-分（默认 17，刻意避开 00/30）
 *   FINANCE_REPORT_PUSH         月报是否推送（1=推送，默认不推送，人工确认后再开）
 */

const prisma = require('../utils/prisma');
const logger = require('../utils/logger');
const audit = require('./finance-audit');
const settlement = require('./finance-settlement');
const reports = require('./finance-reports');

const DEFAULTS = {
  FINANCE_WORKER_ENABLED: 1,
  FINANCE_AUDIT_INTERVAL_MIN: 30,
  FINANCE_REPORT_DAY: 1,
  FINANCE_REPORT_PUSH_HOUR: 1,
  FINANCE_REPORT_PUSH_MINUTE: 17,
  FINANCE_REPORT_PUSH: 0
};

/** 巡检间隔下限（毫秒）—— 与配置项 min=5 一致 */
const MIN_INTERVAL_MS = 5 * 60 * 1000;
/** 巡检间隔默认值（毫秒） */
const DEFAULT_INTERVAL_MS = 30 * 60 * 1000;

/** 月报推送时刻默认值（时/分）—— 刻意避开整点与半点 */
const DEFAULT_PUSH_HOUR = 1;
const DEFAULT_PUSH_MINUTE = 17;

const state = {
  timer: null,
  running: false,
  intervalMs: DEFAULT_INTERVAL_MS,
  lastAuditAt: null,
  lastReportAt: null,
  lastPushAt: null,
  lastError: null,
  reportTimer: null,
  reportTimerAt: null
};

/**
 * 解析配置值（2026-12-10 修复 D1）
 *
 * 缺陷：原实现用 `Number(r.value)` 解析 settings 表里的值，
 *   而 runtime-config.saveBatch 对 boolean 型配置落库的是字符串 'true'/'false'。
 *   Number('true') === NaN → Number.isFinite(NaN) === false
 *   → 库值被静默丢弃、回落到硬编码默认值。
 *   生产实测后果：FINANCE_REPORT_PUSH='true' 却回落 0（月报从不推送）；
 *   FINANCE_WORKER_ENABLED='false' 却回落 1（总开关关不掉）。
 *
 * 修复：按配置项声明类型解析，与 runtime-config.coerce 口径保持一致
 *   —— 后台界面显示"已开启"，worker 的实际行为就必须同样是"开启"。
 *
 * @param {string} value settings 表里的原始字符串
 * @returns {number|null} 解析结果；无法解析返回 null（调用方回落默认）
 */
const parseConfigValue = value => {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (raw === '') return null;
  if (raw === 'true') return 1;
  if (raw === 'false') return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
};

const getConfig = async () => {
  const cfg = { ...DEFAULTS };
  try {
    const rows = await prisma.setting.findMany({ where: { key: { in: Object.keys(DEFAULTS) } } });
    for (const r of rows) {
      const parsed = parseConfigValue(r.value);
      if (parsed !== null) cfg[r.key] = parsed;
    }
  } catch (e) {
    /* 回落默认 */
  }
  return cfg;
};

/**
 * 巡检间隔（分钟）→ 毫秒（2026-12-10 修复 D2）
 *
 * 缺陷：FINANCE_AUDIT_INTERVAL_MIN 已注册、可保存、显示在后台界面上，
 *   但 worker.start() 无参调用 → setInterval 固定 30 分钟，
 *   getConfig() 读出的该值从未被使用 → 改配置毫无反应。
 *
 * @param {number} minutes 配置的间隔分钟数
 * @returns {number} 实际使用的毫秒数（下限 5 分钟）
 */
const resolveIntervalMs = minutes => {
  if (minutes === undefined || minutes === null || minutes === '') return DEFAULT_INTERVAL_MS;
  const n = Number(minutes);
  // 非数字 → 视为未配置，用默认值
  if (!Number.isFinite(n)) return DEFAULT_INTERVAL_MS;
  // 已配置但低于下限（配置项 min=5）→ 抬到下限，保证至少 5 分钟跑一轮
  return Math.max(MIN_INTERVAL_MS, Math.round(n) * 60 * 1000);
};

/** 执行一次巡检批次 */
const runAuditBatch = async () => {
  try {
    const res = await audit.runAudit({});
    state.lastAuditAt = new Date().toISOString();
    state.lastError = null;
    if (res.checked) {
      logger.warn(
        { issues: res.checked, raised: res.raised, resolved: res.resolved },
        '[finance-worker] 账实巡检发现异常，已产生告警'
      );
    }
    const overdue = await settlement.scanOverdue();
    return { ...res, overdue };
  } catch (e) {
    state.lastError = e && e.message ? e.message : String(e);
    logger.error({ err: state.lastError }, '[finance-worker] 巡检失败');
    return { checked: 0, raised: 0, resolved: 0, error: state.lastError };
  }
};

/** 月报应包含的全部报表 key（补建 G5：新增 book_diff 账实差异巡检） */
const MONTHLY_REPORT_KEYS = ['finance_summary', 'trial_balance', 'receivables', 'settlement', 'book_diff'];

/**
 * 解析月报推送时刻（时/分）
 *
 * 为什么要显式配置时刻（2026-12-10）：
 *   原实现只在「生成日当天」的第一轮巡检就生成并推送，而巡检是 setInterval，
 *   触发相位取决于**进程启动时间**——完全不可控，可能正好落在整点/半点。
 *   飞书等机器人平台在整点/半点限流更严（飞书官方明确提示避开 10:00、17:30），
 *   超限消息**直接丢弃不排队**，月报会静默丢失。
 *
 * @returns {{hour:number, minute:number}} 已夹取到合法范围的时刻
 */
const resolvePushTime = cfg => {
  const rawHour = Number(cfg && cfg.FINANCE_REPORT_PUSH_HOUR);
  const rawMin = Number(cfg && cfg.FINANCE_REPORT_PUSH_MINUTE);
  const hour = Number.isFinite(rawHour) ? Math.min(23, Math.max(0, Math.round(rawHour))) : DEFAULT_PUSH_HOUR;
  const minute = Number.isFinite(rawMin) ? Math.min(59, Math.max(0, Math.round(rawMin))) : DEFAULT_PUSH_MINUTE;
  return { hour, minute };
};

/**
 * 判断是否该跑月报
 * 补建 G5：原实现只看 finance_summary 一个 key 是否存在，
 *   部分生成时会误判为"已完成"而永久跳过其余报表 → 改为全量 key 判断。
 * 补跑：当天任意时刻进入都应触发（不依赖精确时刻窗口）。
 */
const shouldRunMonthlyReport = async cfg => {
  if (!cfg.FINANCE_REPORT_DAY) return false;
  const now = new Date();
  if (now.getDate() !== Number(cfg.FINANCE_REPORT_DAY)) return false;
  const period = reports._lastMonth();
  const existing = await prisma.finReportSnapshotV1.findMany({
    where: { reportKey: { in: MONTHLY_REPORT_KEYS }, periodType: 'month', period },
    select: { reportKey: true }
  });
  const done = new Set(existing.map(r => r.reportKey));
  const missing = MONTHLY_REPORT_KEYS.filter(k => !done.has(k));
  // 全部齐全才算完成
  return missing.length > 0 ? missing : false;
};

/**
 * 距本月推送时刻还有多久（毫秒）；已过点返回 0
 *
 * 定时精度说明：巡检间隔为 setInterval，触发相位取决于进程启动时间，
 *   因此不能靠"巡检轮询到点就发"——那仍可能落在整点。
 *   本函数配合精确预约定时器（scheduleReportAt），把推送钉在配置时刻上。
 */
const msUntilPushTime = (cfg, now = new Date()) => {
  const { hour, minute } = resolvePushTime(cfg);
  const target = new Date(now);
  target.setHours(hour, minute, 0, 0);
  // 已过点则视为「立即」（可能是补跑场景）
  return target.getTime() <= now.getTime() ? 0 : target.getTime() - now.getTime();
};

/**
 * 生成并推送月报
 * @param {object} cfg
 * @param {string[]} onlyKeys 仅生成指定 key（补跑时传缺失项；缺省则生成全部）
 */
const runMonthlyReport = async (cfg, onlyKeys) => {
  const period = reports._lastMonth();
  const keys = Array.isArray(onlyKeys) && onlyKeys.length ? onlyKeys : MONTHLY_REPORT_KEYS;
  const out = [];
  for (const key of keys) {
    try {
      const { snapshot } = await reports.saveSnapshot(key, period, { status: 'final', actor: 'finance-worker' });
      let push = { pushed: false, targets: [], channels: [], failures: [] };
      if (Number(cfg.FINANCE_REPORT_PUSH) === 1) {
        push = await reports.pushSnapshot(snapshot.id);
      }
      out.push({
        key,
        snapshotId: snapshot.id,
        rowCount: snapshot.rowCount,
        push: { pushed: !!push.pushed, channels: push.channels || [], error: push.error || null }
      });
    } catch (e) {
      out.push({ key, error: e && e.message ? e.message : String(e) });
    }
  }
  state.lastReportAt = new Date().toISOString();
  logger.info(
    { period, reports: out.length, pushed: out.filter(o => o.push && o.push.pushed).length },
    '[finance-worker] 月度报表已生成'
  );
  return { period, reports: out };
};

/**
 * 预约月报在指定时刻精确执行（2026-12-10）
 *
 * 为什么需要一次性定时器而不是靠巡检轮询：
 *   巡检是 setInterval(间隔分钟)，触发相位取决于进程启动时刻，
 *   相位本身可能落在 :00 / :30 —— 正是机器人平台限流最严的时段。
 *   一次性定时器可以把推送精确钉在配置时刻（如 01:17）。
 *
 * setTimeout 单次上限约 24.8 天（2^31-1 ms）；月报最长间隔 28 天，
 *   因此这里对超过上限的等待做分段处理，避免定时器溢出立即触发。
 */
const scheduleReportAt = (waitMs, cfg) => {
  const MAX_TIMEOUT = 24 * 60 * 60 * 1000 - 60 * 1000; // 略小于 2^31-1 上限
  const delay = Math.max(0, Math.min(waitMs, MAX_TIMEOUT));
  if (state.reportTimer) {
    // 已有预约：目标时刻未变则不重复预约
    if (state.reportTimerAt === waitMs) return;
    clearTimeout(state.reportTimer);
    state.reportTimer = null;
  }
  state.reportTimerAt = waitMs;
  const { hour, minute } = resolvePushTime(cfg);
  logger.info(
    { waitMs, at: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` },
    '[finance-worker] 已预约月报推送时刻'
  );
  state.reportTimer = setTimeout(() => {
    state.reportTimer = null;
    state.reportTimerAt = null;
    // 到点后重新走一轮：期间可能已被其他路径跑过，由 shouldRunMonthlyReport 幂等兜底
    tick().catch(() => {});
  }, delay);
  state.reportTimer.unref?.();
};

/** 一轮调度 */
const tick = async () => {
  if (state.running) return null;
  state.running = true;
  try {
    const cfg = await getConfig();
    if (!Number(cfg.FINANCE_WORKER_ENABLED)) return null;
    // 巡检间隔配置变更 → 重建定时器（修复 D2：改配置必须真的生效）
    try {
      syncInterval(cfg);
    } catch (e) {
      logger.error({ err: (e && e.message) || String(e) }, '[finance-worker] 调度间隔同步失败');
    }
    const auditRes = await runAuditBatch();

    // 推送重试（补建 G3）：与巡检同批执行，不新增定时器
    let pushRes = null;
    try {
      const queue = require('./finance-push-queue');
      pushRes = await queue.retryPending(20);
      if (pushRes.retried) {
        state.lastPushAt = new Date().toISOString();
        logger.warn({ ...pushRes }, '[finance-worker] 推送重试：部分投递仍未成功');
      }
    } catch (e) {
      logger.error({ err: (e && e.message) || String(e) }, '[finance-worker] 推送重试失败');
    }

    // 客服待办超时扫描（0024）：复用同一巡检批次，不新增定时器；
    // 只做事后升级与留痕，失败绝不影响账务巡检结果。
    try {
      const kefuTodo = require('./kefu-todo');
      const sweepRes = await kefuTodo.sweep({ limit: 100 });
      if (sweepRes && sweepRes.escalated) {
        logger.warn({ scanned: sweepRes.scanned, escalated: sweepRes.escalated }, '[finance-worker] 客服待办超时升级');
      }
    } catch (e) {
      logger.error({ err: (e && e.message) || String(e) }, '[finance-worker] 客服待办扫描失败');
    }

    let reportRes = null;
    const missing = await shouldRunMonthlyReport(cfg);
    if (missing) {
      // 2026-12-10：月报推送改为「精确预约到配置时刻」
      // 原实现在生成日首轮巡检就推送，触发相位取决于进程启动时间，
      //   可能正好落在整点/半点 → 飞书等平台限流丢消息。
      // 现在：未到配置时刻则预约一次性定时器，到点精确触发；
      //       若配置时刻已过（补跑/重启后），立即执行。
      const wait = msUntilPushTime(cfg);
      if (wait === 0) {
        reportRes = await runMonthlyReport(cfg, missing);
      } else {
        scheduleReportAt(wait, cfg);
      }
    }
    return { audit: auditRes, push: pushRes, report: reportRes };
  } catch (e) {
    state.lastError = e && e.message ? e.message : String(e);
    logger.error({ err: state.lastError }, '[finance-worker] tick 失败');
    return null;
  } finally {
    state.running = false;
  }
};

/**
 * 重建调度定时器（2026-12-10 修复 D2）
 * 间隔来自配置 FINANCE_AUDIT_INTERVAL_MIN，配置变更后下一轮巡检即生效。
 *
 * @param {number} intervalMs 实际间隔（毫秒）
 */
const applyInterval = intervalMs => {
  const ms = Math.max(MIN_INTERVAL_MS, Number(intervalMs) || DEFAULT_INTERVAL_MS);
  if (state.timer && state.intervalMs === ms) return ms;
  if (state.timer) clearInterval(state.timer);
  state.intervalMs = ms;
  state.timer = setInterval(() => {
    tick().catch(() => {});
  }, ms);
  state.timer.unref?.();
  logger.info({ intervalMs: ms }, '[finance-worker] 财务巡检/报表调度已启动');
  return ms;
};

/**
 * 按当前配置同步调度间隔（2026-12-10 修复 D2）
 * 每轮巡检调用：后台改了间隔后，最多一个旧周期内自动生效。
 *
 * @param {object} cfg getConfig() 的返回值
 * @returns {number} 生效后的间隔（毫秒）
 */
const syncInterval = cfg => {
  const desired = resolveIntervalMs(cfg && cfg.FINANCE_AUDIT_INTERVAL_MIN);
  if (!state.timer) {
    // 尚未 start()：只记录期望间隔，由 start() 读取配置后初始化
    state.intervalMs = desired;
    return desired;
  }
  return applyInterval(desired);
};

const start = async () => {
  if (state.timer) return;
  // 首次启动按配置设定间隔（而不是写死 30 分钟）
  let cfg = { ...DEFAULTS };
  try {
    cfg = await getConfig();
  } catch (e) {
    /* 回落默认 */
  }
  applyInterval(resolveIntervalMs(cfg.FINANCE_AUDIT_INTERVAL_MIN));
  // 启动后延迟跑一次首轮巡检（避免与进程启动抢资源）
  setTimeout(() => {
    tick().catch(() => {});
  }, 15000).unref?.();
};

const stop = () => {
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
  if (state.reportTimer) {
    clearTimeout(state.reportTimer);
    state.reportTimer = null;
    state.reportTimerAt = null;
  }
};

const status = () => ({
  running: !!state.timer,
  intervalMs: state.intervalMs,
  lastAuditAt: state.lastAuditAt,
  lastReportAt: state.lastReportAt,
  lastPushAt: state.lastPushAt,
  lastError: state.lastError,
  monthlyReportKeys: MONTHLY_REPORT_KEYS
});

module.exports = {
  DEFAULTS,
  MIN_INTERVAL_MS,
  DEFAULT_INTERVAL_MS,
  DEFAULT_PUSH_HOUR,
  DEFAULT_PUSH_MINUTE,
  MONTHLY_REPORT_KEYS,
  start,
  stop,
  tick,
  status,
  getConfig,
  parseConfigValue,
  resolveIntervalMs,
  syncInterval,
  resolvePushTime,
  msUntilPushTime,
  scheduleReportAt,
  runAuditBatch,
  runMonthlyReport,
  shouldRunMonthlyReport,
  reports
};
