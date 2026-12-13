'use strict';

/**
 * services/lottery/eligibility.js —— 参与资格判定（单一判定入口，前后台共用）
 *
 * 规则（对应业务约定，全部留痕，便于申诉复核）：
 *   1. 已完成演出预约签约（合同号/合同附件至少一项）
 *   2. 业务类型为「庙会」演出（不含票务售卖/核销，本系统不读票务表）
 *   3. 签约场次 ≥ 4 天且 ≥ 8 场
 *   4. 订单未取消/未退款，且订单合计总价 > 0
 */

const { toNum } = require('./money');

const ALLOWED_STATUS = ['confirmed', 'partial_paid', 'paid', 'performance', 'completed'];

/**
 * 套餐类型码 → 中文标签（与后台 orders.html 筛选项保持一致）。
 * 码值兼容背景：系统内 packageType 存英文码（temple_fair），
 * 而抽奖配置 packageMatch 可能为中文关键词（庙会）——判定需双向兼容。
 */
const PACKAGE_LABELS = {
  temple_fair: '庙会包场',
  cultural_tourism: '文旅演出',
  campus_tour: '校园巡演',
  custom: '定制场次'
};

const dayKey = d => {
  if (!d) {
    return null;
  }
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) {
    return null;
  }
  // 东八区自然日
  const cn = new Date(dt.getTime() + 8 * 3600 * 1000);
  return `${cn.getUTCFullYear()}-${String(cn.getUTCMonth() + 1).padStart(2, '0')}-${String(cn.getUTCDate()).padStart(2, '0')}`;
};

const countDistinctDays = schedules => {
  const set = new Set();
  (schedules || []).forEach(s => {
    const k = dayKey(s.scheduleDateStart);
    if (k) {
      set.add(k);
    }
  });
  return set.size;
};

const diffDaysInclusive = (start, end) => {
  if (!start || !end) {
    return 0;
  }
  const a = new Date(start);
  const b = new Date(end);
  if (isNaN(a.getTime()) || isNaN(b.getTime())) {
    return 0;
  }
  const ms = new Date(dayKey(b) + 'T00:00:00Z').getTime() - new Date(dayKey(a) + 'T00:00:00Z').getTime();
  return Math.floor(ms / 86400000) + 1;
};

/**
 * 排期行覆盖的自然日并集：每行按 [scheduleDateStart, scheduleDateEnd] 区间展开。
 * 背景：预定联动会为整个预约档期建一条「合并占位行」（4 天 = 1 行），
 * 若仅按行首日去重会误算成 1 天 → 资格判定须展开区间。
 * 上限 400 天防脏数据（如 start>end 或超长区间）扫爆。
 */
const scheduleUnionDays = schedules => {
  const set = new Set();
  (schedules || []).forEach(s => {
    const startK = dayKey(s.scheduleDateStart);
    if (!startK) {
      return;
    }
    const endRaw = dayKey(s.scheduleDateEnd) || startK;
    const a = new Date(startK + 'T00:00:00Z');
    const b = new Date(endRaw + 'T00:00:00Z');
    if (isNaN(a.getTime()) || isNaN(b.getTime()) || b < a || b - a > 400 * 86400000) {
      set.add(startK);
      return;
    }
    for (let t = a.getTime(); t <= b.getTime(); t += 86400000) {
      set.add(new Date(t).toISOString().slice(0, 10));
    }
  });
  return set.size;
};

/**
 * 纯函数判定：传入订单快照，返回判定结果（不写库，便于测试与预校验）
 */
function evaluate(order, config) {
  const cfg = config || { minDays: 4, minShows: 8, packageMatch: '庙会' };
  const checks = [];

  const push = (code, label, pass, detail) =>
    checks.push({ code, label, pass, detail: detail == null ? '' : String(detail) });

  const exists = !!order;
  push('order_exists', '订单存在', exists, exists ? order.orderNo : '未找到订单');
  if (!exists) {
    return { pass: false, checks, days: 0, shows: 0, baseAmount: 0, packageType: null };
  }

  const statusOk = ALLOWED_STATUS.includes(order.status);
  push('status', '订单已生效', statusOk, `当前状态 ${order.status || '-'}`);

  const contractNo = (order.contractNo || '').trim();
  const contractUrl = (order.contractUrl || '').trim();
  const signed = !!(contractNo || contractUrl);
  push('contract', '已完成签约', signed, signed ? contractNo || '已上传合同附件' : '缺少合同编号/合同附件');

  const packageType = (order.appointment && order.appointment.packageType) || null;
  const pkgLabel = PACKAGE_LABELS[packageType] || '';
  // 双向兼容：配置值可为英文码（temple_fair）或中文关键词（庙会/庙会包场），
  // 匹配域 = 原始码 + 中文标签（packageType 若历史脏数据直接存中文也天然覆盖）
  const kw = (cfg.packageMatch || '').trim();
  const pkgHaystack = `${packageType || ''}|${pkgLabel}`;
  const packageOk = kw ? (packageType ? pkgHaystack.indexOf(kw) >= 0 : false) : true;
  push(
    'package',
    `${kw || '庙会'}类演出`,
    packageOk,
    packageType ? `${packageType}（${pkgLabel || '无标签'}）` : '未标注业务类型'
  );

  // 天数：排期行日期区间展开并集 与 订单演出日期区间 取较大者
  // （合并占位行 1 行 4 天按区间展开算 4 天；无排期时回落演出日期字段）
  const scheduleUnion = scheduleUnionDays(order.schedules);
  const dateRange = diffDaysInclusive(order.performanceStartDate, order.performanceEndDate);
  const days = Math.max(scheduleUnion, dateRange);
  push(
    'days',
    `演出天数 ≥ ${cfg.minDays} 天`,
    days >= cfg.minDays,
    `${days} 天（排期并集 ${scheduleUnion} / 演出区间 ${dateRange}）`
  );

  // 场次：排期行数 与 订单合同声明场次 取较大者
  // （占位行 1 行不代表真实场次；performanceCount 是签约订单的合同承诺场次）
  const scheduleRows = (order.schedules || []).length;
  const declaredShows = Number(order.performanceCount) || 0;
  const shows = Math.max(scheduleRows, declaredShows);
  push(
    'shows',
    `演出场次 ≥ ${cfg.minShows} 场`,
    shows >= cfg.minShows,
    `${shows} 场（排期 ${scheduleRows} / 合同声明 ${declaredShows}）`
  );

  const finalAmount = toNum(order.finalAmount);
  const totalAmount = toNum(order.totalAmount);
  const baseAmount = finalAmount > 0 ? finalAmount : totalAmount;
  push('amount', '订单合计总价 > 0', baseAmount > 0, `${baseAmount} 元`);

  return {
    pass: checks.every(c => c.pass),
    checks,
    days,
    shows,
    baseAmount,
    packageType,
    performanceStartDate: order.performanceStartDate || null,
    performanceEndDate: order.performanceEndDate || null,
    orderNo: order.orderNo,
    status: order.status,
    contractNo: contractNo || null
  };
}

/** 取订单快照（含档期） */
async function loadOrder(prisma, orderId) {
  return prisma.order.findUnique({
    where: { id: orderId },
    include: {
      appointment: true,
      schedules: { select: { id: true, scheduleDateStart: true, scheduleDateEnd: true, status: true } }
    }
  });
}

const rejectText = result => {
  const failed = (result.checks || []).filter(c => !c.pass);
  return failed.map(c => `${c.label}（${c.detail}）`).join('；');
};

module.exports = {
  evaluate,
  loadOrder,
  rejectText,
  ALLOWED_STATUS,
  dayKey,
  countDistinctDays,
  diffDaysInclusive,
  scheduleUnionDays,
  PACKAGE_LABELS
};
