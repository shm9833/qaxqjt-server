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
  const kw = (cfg.packageMatch || '').trim();
  const packageOk = kw ? !!(packageType && packageType.indexOf(kw) >= 0) : true;
  push('package', `${kw || '庙会'}类演出`, packageOk, packageType || '未标注业务类型');

  const scheduleDays = countDistinctDays(order.schedules);
  const days = scheduleDays || diffDaysInclusive(order.performanceStartDate, order.performanceEndDate);
  push('days', `演出天数 ≥ ${cfg.minDays} 天`, days >= cfg.minDays, `${days} 天`);

  const shows = (order.schedules || []).length || Number(order.performanceCount) || 0;
  push('shows', `演出场次 ≥ ${cfg.minShows} 场`, shows >= cfg.minShows, `${shows} 场`);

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
      schedules: { select: { id: true, scheduleDateStart: true, status: true } }
    }
  });
}

const rejectText = result => {
  const failed = (result.checks || []).filter(c => !c.pass);
  return failed.map(c => `${c.label}（${c.detail}）`).join('；');
};

module.exports = { evaluate, loadOrder, rejectText, ALLOWED_STATUS, dayKey, countDistinctDays, diffDaysInclusive };
