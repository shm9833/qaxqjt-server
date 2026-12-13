'use strict';

/**
 * services/lottery/attempt-reconciler.js —— 抽奖流程(attempt)终态一致性对账与自愈
 *
 * 【为什么需要这个模块】
 * 2026-12-10 真机盯测发现：抽奖全量业务流程已执行完成（账户 drawn、派息落账、事件日志齐全），
 * 但 lottery_draw_attempts 行始终停在 spinning。根因是 service.draw() 的事务回调里存在一句
 * 提前 `return { raced: false };`，把其后的 `tx.lotteryDrawAttempt.update({status:'completed'})`
 * 变成了不可达的死代码 —— 业务写入在 return 之前随事务提交（所以钱是对的），
 * 而流程终态回写在 return 之后（所以流程永远卡住）。
 *
 * 此类"业务成功、流程未终结"的状态不一致，仅靠一次修复无法杜绝。本模块提供三层防护：
 *   L1 兜底自愈 ensureTerminalAttempt()  —— 落奖后校验 attempt 终态，缺失则幂等补偿；
 *   L2 存量对账 sweepStaleAttempts()      —— 扫描历史 spinning 行，按账户事实修正终态；
 *   L3 一致性巡检 auditAttemptConsistency() —— 只读体检，输出异常清单供后台/运维使用。
 *
 * 【状态机（唯一事实来源）】
 *   spinning ──落奖成功──> completed
 *      │
 *      ├──资格不成立/无财务──> completed（financeTriggered=false）
 *      ├──执行异常────────> failed
 *      └──超过 TTL────────> expired
 *   终态（completed/failed/expired）不可被再次改写，保证 complete 幂等。
 */

const { nanoid } = require('nanoid');
const { idByCtx, nowMs } = require('../../config');

/** 终态集合：进入后不再被任何路径改写 */
const TERMINAL_STATUSES = Object.freeze(['completed', 'failed', 'expired']);
/** 中间态：流程进行中 */
const RUNNING_STATUSES = Object.freeze(['spinning']);
/** 账户侧"已开奖"事实 */
const DRAWN_ACCOUNT_STATUSES = Object.freeze(['drawn', 'settling', 'settled', 'pending_review']);

const isTerminal = status => TERMINAL_STATUSES.includes(String(status || ''));
const isRunning = status => RUNNING_STATUSES.includes(String(status || ''));

function safeParse(value, fallback = null) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch (_e) {
    return fallback;
  }
}

/**
 * 写入抽奖事件日志（与 draw-flow.writeLog 同构，但不引入 draw-flow 以避免循环依赖）
 */
async function writeEvent({
  prisma,
  accountId = null,
  orderId = null,
  event,
  level = 'info',
  payload = {},
  operator = null
}) {
  try {
    await prisma.lotteryEventLog.create({
      data: {
        id: idByCtx('lotevt', 12, nanoid),
        accountId,
        orderId,
        event,
        level,
        payloadJson: JSON.stringify(payload),
        operator,
        ts: BigInt(nowMs())
      }
    });
    return true;
  } catch (_e) {
    return false;
  }
}

/**
 * 依据账户与派息事实，重建抽奖结果快照（供补偿写入 resultJson，保证前端可回放）
 */
async function rebuildResultSnapshot({ prisma, account, attempt }) {
  if (!account) return null;
  let payouts = [];
  try {
    payouts = await prisma.lotteryPayout.findMany({
      where: { accountId: account.id },
      orderBy: { createdAt: 'asc' }
    });
  } catch (_e) {
    payouts = [];
  }
  const paid = payouts.filter(p => p.status === 'paid');
  const instant = paid.find(p => p.stage === 'instant');
  const final = paid.find(p => p.stage === 'final');
  const num = v => Number(v == null ? 0 : v);
  return {
    alreadyDrawn: false,
    orderNo: account.orderNo,
    customerName: maskName(account.customerName),
    tierLabel: safeParse(attempt && attempt.reservedTierJson, {})?.label || '已开奖',
    draw: {
      poolAmount: num(account.poolAmount),
      instantAmount: instant ? num(instant.amount) : num(account.instantAmount),
      finalAmount: final ? num(final.amount) : num(account.finalAmount),
      baseAmount: num(account.baseAmount),
      rate: num(account.poolRate)
    },
    financeTriggered: true,
    reconciled: true
  };
}

function maskName(name) {
  const s = String(name || '');
  if (s.length <= 1) return s || '签约人';
  if (s.length === 2) return `${s[0]}*`;
  return `${s[0]}${'*'.repeat(Math.max(1, s.length - 2))}${s[s.length - 1]}`;
}

/**
 * L1 兜底自愈：确保 attempt 进入终态。
 *
 * 调用时机：抽奖落账成功之后、返回前端之前。若 attempt 已是终态则直接返回（幂等）；
 * 若仍处于 spinning（说明回写路径被再次破坏），则依据"钱已发"的事实补写 completed。
 *
 * @param {object} p
 * @param {object} p.prisma
 * @param {string} p.attemptId
 * @param {object} [p.expected]   期望写入的终态字段 { status, financeEligible, financeTriggered, resultJson, financeUserPeriodKey }
 * @param {string} [p.operator]
 * @param {string} [p.reason]     补偿原因，写入事件日志便于追溯
 */
async function ensureTerminalAttempt({
  prisma,
  attemptId,
  expected = {},
  operator = 'system',
  reason = 'post_draw_guard'
}) {
  const id = String(attemptId || '').trim();
  if (!id) return { ok: false, code: 'ATTEMPT_ID_MISSING', repaired: false };

  const attempt = await prisma.lotteryDrawAttempt.findUnique({ where: { id } });
  if (!attempt) return { ok: false, code: 'ATTEMPT_NOT_FOUND', repaired: false };
  if (isTerminal(attempt.status)) {
    return { ok: true, code: 'ALREADY_TERMINAL', repaired: false, status: attempt.status };
  }
  if (!isRunning(attempt.status)) {
    // 未知状态不做自动改写，避免掩盖更深层的数据问题，交由巡检报警
    return { ok: false, code: 'UNEXPECTED_STATUS', repaired: false, status: attempt.status };
  }

  const now = new Date();
  const targetStatus = expected.status || 'completed';
  const data = {
    status: targetStatus,
    financeEligible: expected.financeEligible != null ? !!expected.financeEligible : !!attempt.financeEligible,
    financeTriggered: expected.financeTriggered != null ? !!expected.financeTriggered : !!attempt.financeTriggered,
    activeOrderKey: null,
    activeUserKey: null,
    errorCode: null,
    errorMessage: null,
    completedAt: now,
    updatedAt: now,
    ts: BigInt(nowMs())
  };
  if (expected.resultJson) {
    data.resultJson =
      typeof expected.resultJson === 'string' ? expected.resultJson : JSON.stringify(expected.resultJson);
  }
  if (expected.financeUserPeriodKey) {
    data.financeUserPeriodKey = expected.financeUserPeriodKey;
  }

  try {
    await prisma.lotteryDrawAttempt.update({ where: { id }, data });
  } catch (e) {
    // financeUserPeriodKey 上有唯一索引：并发下可能已被另一条流程占用，此时降级为不带周期键重试，
    // 保证流程终态一定要落地（周期唯一性由账户侧 status='drawn' 二次防线兜底）。
    if (expected.financeUserPeriodKey && e && (e.code === 'P2002' || /unique/i.test(String(e.message || '')))) {
      delete data.financeUserPeriodKey;
      await prisma.lotteryDrawAttempt.update({ where: { id }, data });
    } else {
      throw e;
    }
  }

  await writeEvent({
    prisma,
    accountId: attempt.accountId,
    orderId: attempt.orderId,
    event: 'draw_flow_reconciled',
    level: 'warn',
    payload: {
      attemptId: id,
      from: attempt.status,
      to: data.status,
      reason,
      financeTriggered: data.financeTriggered,
      periodKey: attempt.periodKey,
      orderNo: attempt.orderNo
    },
    operator
  });

  return { ok: true, code: 'REPAIRED', repaired: true, from: attempt.status, status: data.status };
}

/**
 * L2 存量对账：扫描长期停留 spinning 的 attempt，按账户/派息事实修正终态。
 *
 * 判定规则（以账户侧事实为准，attempt 侧为准会自相矛盾）：
 *   - 账户已开奖（drawn/settling/settled）或已存在派息记录 → 钱已发，流程必须 completed；
 *   - 账户仍在 eligible 且无派息 → 未开奖，流程置 failed 并释放流程锁。
 *
 * @returns {{scanned:number, repairedCompleted:number, repairedFailed:number, skipped:number, errors:Array, dryRun:boolean}}
 */
async function sweepStaleAttempts({
  prisma,
  olderThanMs = 60 * 1000,
  limit = 200,
  operator = 'system',
  dryRun = false
} = {}) {
  const cutoff = new Date(Date.now() - Math.max(1000, Number(olderThanMs) || 60000));
  const stat = { scanned: 0, repairedCompleted: 0, repairedFailed: 0, skipped: 0, errors: [], dryRun: !!dryRun };

  const rows = await prisma.lotteryDrawAttempt.findMany({
    where: { status: { in: RUNNING_STATUSES }, startedAt: { lt: cutoff } },
    orderBy: { startedAt: 'asc' },
    take: Math.min(1000, Math.max(1, Number(limit) || 200))
  });
  stat.scanned = rows.length;

  for (const attempt of rows) {
    try {
      const account = await resolveAccount({ prisma, attempt });
      const drawn = !!(account && DRAWN_ACCOUNT_STATUSES.includes(account.status));
      let payoutExists = false;
      if (attempt.accountId) {
        const cnt = await prisma.lotteryPayout.count({ where: { accountId: attempt.accountId } });
        payoutExists = cnt > 0;
      }
      const moneyOut = drawn || payoutExists;

      if (moneyOut) {
        if (!dryRun) {
          const resultJson = await rebuildResultSnapshot({ prisma, account, attempt });
          await ensureTerminalAttempt({
            prisma,
            attemptId: attempt.id,
            expected: {
              status: 'completed',
              financeEligible: true,
              financeTriggered: true,
              resultJson,
              financeUserPeriodKey: attempt.userId ? `${attempt.periodKey}:${attempt.userId}` : null
            },
            operator,
            reason: 'stale_sweep_completed'
          });
        }
        stat.repairedCompleted++;
      } else {
        if (!dryRun) {
          const now = new Date();
          await prisma.lotteryDrawAttempt.update({
            where: { id: attempt.id },
            data: {
              status: 'failed',
              activeOrderKey: null,
              activeUserKey: null,
              errorCode: 'DRAW_STALE_ABANDONED',
              errorMessage: '流程超时未提交开奖且账户未产生派息，流程作废并释放锁',
              completedAt: now,
              updatedAt: now,
              ts: BigInt(nowMs())
            }
          });
          await writeEvent({
            prisma,
            accountId: attempt.accountId,
            orderId: attempt.orderId,
            event: 'draw_flow_abandoned',
            level: 'warn',
            payload: { attemptId: attempt.id, orderNo: attempt.orderNo, periodKey: attempt.periodKey },
            operator
          });
        }
        stat.repairedFailed++;
      }
    } catch (e) {
      stat.errors.push({ attemptId: attempt.id, orderNo: attempt.orderNo, error: String(e && e.message) });
    }
  }

  return stat;
}

/**
 * L3 只读体检：输出当前所有"账户已开奖但流程未终结"的不一致清单。
 */
async function auditAttemptConsistency({ prisma, limit = 500 } = {}) {
  const rows = await prisma.lotteryDrawAttempt.findMany({
    where: { status: { in: RUNNING_STATUSES } },
    orderBy: { startedAt: 'asc' },
    take: Math.min(2000, Math.max(1, Number(limit) || 500))
  });
  const issues = [];
  for (const attempt of rows) {
    const account = await resolveAccount({ prisma, attempt });
    const drawn = !!(account && DRAWN_ACCOUNT_STATUSES.includes(account.status));
    if (drawn) {
      issues.push({
        attemptId: attempt.id,
        orderNo: attempt.orderNo,
        accountId: account.id,
        accountStatus: account.status,
        startedAt: attempt.startedAt,
        reason: 'ACCOUNT_DRAWN_BUT_ATTEMPT_RUNNING'
      });
    }
  }
  return { checked: rows.length, running: rows.length, inconsistent: issues.length, issues };
}

async function resolveAccount({ prisma, attempt }) {
  if (attempt.accountId) {
    const acc = await prisma.lotteryAccount.findUnique({ where: { id: attempt.accountId } });
    if (acc) return acc;
  }
  if (attempt.orderId) {
    const acc = await prisma.lotteryAccount.findUnique({ where: { orderId: attempt.orderId } });
    if (acc) return acc;
  }
  if (attempt.orderNo) {
    const acc = await prisma.lotteryAccount.findFirst({ where: { orderNo: attempt.orderNo } });
    if (acc) return acc;
  }
  return null;
}

module.exports = {
  TERMINAL_STATUSES,
  RUNNING_STATUSES,
  DRAWN_ACCOUNT_STATUSES,
  isTerminal,
  isRunning,
  ensureTerminalAttempt,
  sweepStaleAttempts,
  auditAttemptConsistency,
  rebuildResultSnapshot
};
