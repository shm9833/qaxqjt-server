'use strict';

/**
 * services/lottery/money.js —— 奖金计算（唯一计算入口，禁止各处自行 round）
 *
 * 计算约定：
 *   base  = 订单合计总价（finalAmount 优先，为 0 时回退 totalAmount）
 *   pool  = round2(base × rate)          rate ∈ [minRate, maxRate] ⊂ [2%, 5%]
 *   inst  = round2(pool × instantShare)  默认 20%
 *   final = round2(pool − inst)          ← 用减法保证 inst + final === pool（无分位漂移）
 */

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** Prisma Decimal / string / number 统一转 number */
const toNum = v => {
  if (v == null) {
    return 0;
  }
  if (typeof v === 'object' && typeof v.toNumber === 'function') {
    return v.toNumber();
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const pct = v => `${round2(toNum(v) * 10000) / 100}%`;

const MONEY_EPS = 0.01;

const computePool = (baseAmount, rate, instantShare, maxCap = null) => {
  const base = round2(toNum(baseAmount));
  const r = toNum(rate);
  const share = toNum(instantShare);

  if (!(base > 0)) {
    throw new Error('订单合计总价必须大于 0');
  }
  if (!(r > 0 && r <= 1)) {
    throw new Error('奖金比例必须落在 (0, 1] 区间');
  }
  if (!(share > 0 && share < 1)) {
    throw new Error('即时发放比例必须落在 (0, 1) 区间');
  }

  const rawPool = round2(base * r);
  // 可选奖金池封顶：仅在配置了正数上限且计算结果超出时封顶。
  // 封顶只收紧奖金池，不改写比例本身；后续 20/80 拆分基于封顶后的池额，保证 inst + final === pool。
  const cap = maxCap == null ? null : toNum(maxCap);
  const poolAmount = cap != null && cap > 0 && rawPool > cap ? round2(cap) : rawPool;
  const instantAmount = round2(poolAmount * share);
  const finalAmount = round2(poolAmount - instantAmount);

  return { baseAmount: base, rate: r, poolAmount, instantAmount, finalAmount, capped: poolAmount < rawPool };
};

/**
 * 复算校验：返回问题清单（空数组 = 通过）
 * 校验项：比例区间 · 池额与订单额一致 · 20/80 拆分一致 · 两阶段发放之和等于池额
 */
const verifyAccount = (account, config, payouts = []) => {
  const issues = [];
  const base = toNum(account.baseAmount);
  const rate = toNum(account.poolRate);
  const pool = toNum(account.poolAmount);
  const inst = toNum(account.instantAmount);
  const fin = toNum(account.finalAmount);

  if (account.poolAmount == null) {
    return { ok: false, issues: [{ code: 'NOT_DRAWN', message: '尚未抽奖，无奖金可校验' }] };
  }
  if (!(base > 0)) {
    issues.push({ code: 'BASE_INVALID', message: `订单总价异常：${base}` });
  }

  if (config) {
    const min = toNum(config.minRate);
    const max = toNum(config.maxRate);
    if (rate < min - 1e-9 || rate > max + 1e-9) {
      issues.push({ code: 'RATE_OUT_OF_BAND', message: `比例 ${pct(rate)} 越界（配置 ${pct(min)}–${pct(max)}）` });
    }
    if (min < 0.02 - 1e-9 || max > 0.05 + 1e-9) {
      issues.push({ code: 'CONFIG_OUT_OF_BAND', message: `配置区间 ${pct(min)}–${pct(max)} 超出 2%–5% 允许范围` });
    }
  }

  const expect = computePool(base, rate, config ? config.instantShare : 0.2, config ? config.maxAmountCap : null);
  if (Math.abs(expect.poolAmount - pool) > MONEY_EPS) {
    issues.push({ code: 'POOL_MISMATCH', message: `奖金池复算不符：应为 ${expect.poolAmount}，实际 ${pool}` });
  }
  if (Math.abs(expect.instantAmount - inst) > MONEY_EPS) {
    issues.push({ code: 'INSTANT_MISMATCH', message: `即时奖励复算不符：应为 ${expect.instantAmount}，实际 ${inst}` });
  }
  if (Math.abs(expect.finalAmount - fin) > MONEY_EPS) {
    issues.push({ code: 'FINAL_MISMATCH', message: `尾款复算不符：应为 ${expect.finalAmount}，实际 ${fin}` });
  }
  if (Math.abs(inst + fin - pool) > MONEY_EPS) {
    issues.push({ code: 'SPLIT_MISMATCH', message: `分阶段合计 ${round2(inst + fin)} ≠ 奖金池 ${pool}` });
  }

  // 发放单核对：结清账户必须"发放合计 = 奖金池"；
  // 未结清账户只禁止超付，并要求即时那笔金额与应发一致（此时尾款本就还没发）
  const active = payouts.filter(p => p.status !== 'cancelled');
  const payoutSum = round2(active.reduce((s, p) => s + toNum(p.amount), 0));

  if (account.status === 'settled') {
    if (active.length && Math.abs(payoutSum - pool) > MONEY_EPS) {
      issues.push({
        code: 'PAYOUT_SUM_MISMATCH',
        message: `结清账户发放合计与奖金池不符（发放 ${payoutSum} / 池 ${pool}）`
      });
    }
    if (!active.length) {
      issues.push({ code: 'SETTLED_WITHOUT_PAYOUT', message: '账户已结清但没有任何发放记录' });
    }
  } else if (account.status !== 'void') {
    if (payoutSum > pool + MONEY_EPS) {
      issues.push({ code: 'OVERPAID', message: `发放合计 ${payoutSum} 超过奖金池 ${pool}` });
    }
    const instPay = active.find(p => p.stage === 'instant');
    if (instPay && Math.abs(toNum(instPay.amount) - inst) > MONEY_EPS) {
      issues.push({
        code: 'INSTANT_PAYOUT_MISMATCH',
        message: `即时发放单金额 ${toNum(instPay.amount)} ≠ 应发 ${inst}`
      });
    }
  }

  return { ok: issues.length === 0, issues };
};

module.exports = { round2, toNum, pct, computePool, verifyAccount, MONEY_EPS };
