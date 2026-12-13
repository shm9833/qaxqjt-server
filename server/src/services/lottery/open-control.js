'use strict';

/**
 * services/lottery/open-control.js —— 抽奖项目开放控制（手动开关 + 自动开放日判定）
 *
 * 规则（优先级从高到低）：
 *   1. 手动开关（管理员后台设置）：开放/关闭，**优先级高于一切自动规则**；
 *   2. 自动判定：
 *      · 固定自动开放日（农历正月初九/正月十五/正月二十/二月初二/三月初三/三月十五/
 *        三月二十八/四月初八/五月初五/六月初六/七月十二/八月十五/九月初九/九月十三 +
 *        公历元旦、除夕）→ 系统自动开放（isFixedOpenDay=true）；
 *      · 其余时段 → 系统自动设置为自由开放状态（isFixedOpenDay=false）。
 *
 * 每日零点自动执行开放状态判定（含进程启动补判），判定快照写入 settings 表
 * （key = lottery_open_state），供后台展示「最近一次判定结果」。
 *
 * 对外：
 *   · evaluate({now})     —— 纯函数式判定（可测试）；
 *   · currentState()      —— 实时判定（带 10 秒内存缓存，HTTP 热路径 <1ms）；
 *   · ensureOpen()        —— 关闭时抛 BusinessError('LOTTERY_CLOSED')；
 *   · startLotteryOpenWorker() —— 每日零点定时判定 + 落库快照。
 */

const prisma = require('../../utils/prisma');
const { nowMs } = require('../../config');
const { BusinessError } = require('../../middleware/error-handler');
const runtimeConfig = require('../runtime-config');
const logger = require('../../utils/logger');
const lunar = require('../lunar-calendar');

const STATE_KEY = 'lottery_open_state';
const CACHE_MS = 10 * 1000;

let cache = { at: 0, state: null };

/**
 * 纯判定：给定时刻返回开放状态（不落库、不发日志）
 * 配置键（registry 注册，后台可视化配置页可改）：
 *   · LOTTERY_MANUAL_CONTROL_ENABLED（boolean）：启用手动控制（false = 自动判定）
 *   · LOTTERY_MANUAL_OPEN（boolean）：手动模式下的开放/关闭
 * @param {{now?:Date, mode?:string, manualState?:string}} [opts] 显式传参优先（供测试与后台预览）
 */
function evaluate(opts = {}) {
  const now = opts.now || new Date();
  let mode = opts.mode;
  let manualState = opts.manualState;
  if (!mode) {
    const manualEnabled = Boolean(runtimeConfig.get('LOTTERY_MANUAL_CONTROL_ENABLED'));
    mode = manualEnabled ? 'manual' : 'auto';
    manualState = runtimeConfig.get('LOTTERY_MANUAL_OPEN') ? 'open' : 'closed';
  } else if (!manualState) {
    manualState =
      String(runtimeConfig.get('LOTTERY_MANUAL_OPEN')) === 'true' || runtimeConfig.get('LOTTERY_MANUAL_OPEN') === true
        ? 'open'
        : 'closed';
  }
  // 判定日期按本地时区（东八区口径），不能截 ISO 串（UTC 日期在零点附近会差一天）
  const judgeDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  // 1) 手动开关优先于一切自动规则
  if (mode === 'manual') {
    const open = manualState === 'open';
    return {
      open,
      mode,
      manualState,
      isFixedOpenDay: null,
      dayName: null,
      judgeDate,
      judgedAt: now.toISOString(),
      reason: open ? 'manual_open' : 'manual_closed',
      reasonText: open ? '管理员已手动开放抽奖' : '管理员已手动关闭抽奖'
    };
  }

  // 2) 自动判定：固定开放日 → 自动开放；其余 → 自由开放
  const fixed = lunar.isFixedOpenDay(now);
  return {
    open: true,
    mode: 'auto',
    manualState,
    isFixedOpenDay: fixed.match,
    dayName: fixed.name,
    judgeDate,
    judgedAt: now.toISOString(),
    reason: fixed.match ? 'auto_fixed_day' : 'auto_free',
    reasonText: fixed.match ? `今日为自动开放日（${fixed.name}）` : '今日为自由开放时段'
  };
}

/** 实时判定（10 秒内存缓存；参数变化立即失效——配置保存走 saveBatch 刷新缓存，此处再加短 TTL 兜底） */
function currentState({ forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && cache.state && now - cache.at < CACHE_MS) {
    return cache.state;
  }
  const state = evaluate();
  cache = { at: now, state };
  return state;
}

/** 抽奖动作前的守卫：关闭即抛业务错误 */
function ensureOpen() {
  const st = currentState();
  if (!st.open) {
    throw new BusinessError('LOTTERY_CLOSED', '抽奖活动当前未开放，请在开放日参与');
  }
  return st;
}

/** 判定语义签名（同日同状态 → 相同签名；judgedAt 时间戳不参与比较） */
function _signature(state) {
  return JSON.stringify({
    open: state.open,
    mode: state.mode,
    manualState: state.manualState,
    isFixedOpenDay: state.isFixedOpenDay,
    dayName: state.dayName,
    reason: state.reason,
    judgeDate: state.judgeDate
  });
}

/** 写入/更新 settings 表中的判定快照（幂等：同日同状态不重复写） */
async function persistSnapshot(state, { updatedAt = null } = {}) {
  const key = STATE_KEY;
  const value = JSON.stringify(state);
  const sig = _signature(state);
  try {
    const existing = await prisma.setting.findUnique({ where: { key } });
    if (existing) {
      let prevSig = '';
      try {
        prevSig = _signature(JSON.parse(existing.value));
      } catch (_e) {
        /* 坏 JSON 视为不同 */
      }
      if (prevSig === sig) {
        return false;
      }
      await prisma.setting.update({
        where: { key },
        data: { value, updatedAt: updatedAt || new Date(), ts: BigInt(nowMs()) }
      });
    } else {
      await prisma.setting.create({
        data: {
          id: `lot_state_${Date.now().toString(36)}`,
          key,
          value,
          group: 'lottery',
          description: '抽奖开放状态每日判定快照（open-control 自动写入）',
          isPublic: false,
          updatedBy: 'lottery-open-worker',
          ts: BigInt(nowMs())
        }
      });
    }
    return true;
  } catch (err) {
    logger.error({ err: err.message }, '[lottery-open] 判定快照写入失败（不影响判定本身）');
    return false;
  }
}

/** 读取最近一次落库的判定快照（供后台展示；无快照返回 null） */
async function lastSnapshot() {
  try {
    const row = await prisma.setting.findUnique({ where: { key: STATE_KEY } });
    if (!row) {
      return null;
    }
    return JSON.parse(row.value);
  } catch (_e) {
    return null;
  }
}

/** 执行一轮每日判定（落库快照；供定时任务与单测调用） */
async function runOnce({ now = new Date() } = {}) {
  const state = evaluate({ now });
  const changed = await persistSnapshot(state);
  logger.info(
    { open: state.open, mode: state.mode, isFixedOpenDay: state.isFixedOpenDay, changed },
    '[lottery-open] 每日判定完成'
  );
  return { state, changed };
}

let timer = null;

function _msUntilNextMidnight(now = new Date()) {
  // 每天 00:00:05 执行（避开整点瞬时负载；提前 5 秒不影响业务口径）
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5, 0);
  return next.getTime() - now.getTime();
}

/** 启动每日零点判定任务（进程启动时立即补判一次） */
function startLotteryOpenWorker() {
  if (timer) {
    return;
  }
  // 启动即判定一次（覆盖重启跨天的情况）
  runOnce().catch(() => {});
  const tick = () => {
    runOnce().catch(() => {});
    timer = setTimeout(tick, _msUntilNextMidnight());
    if (timer.unref) {
      timer.unref();
    }
  };
  timer = setTimeout(tick, _msUntilNextMidnight());
  if (timer.unref) {
    timer.unref();
  }
  logger.info('[lottery-open] 每日零点开放判定任务已启动');
}

function stopLotteryOpenWorker() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
    logger.info('[lottery-open] 每日判定任务已停止');
  }
}

module.exports = {
  STATE_KEY,
  evaluate,
  currentState,
  ensureOpen,
  persistSnapshot,
  lastSnapshot,
  runOnce,
  startLotteryOpenWorker,
  stopLotteryOpenWorker,
  _msUntilNextMidnight
};
