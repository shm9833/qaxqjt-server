'use strict';

/**
 * src/services/finance-voucher-no.js
 * I-11：凭证号按业务域分段 + 日内连续序号
 *
 * 整改前的问题：
 *   - 凭证号 = 前缀 + 东八区时间戳(到分钟) + 随机段，如 LSR202611092156SK8N
 *     → 同一分钟内多张凭证无法排序；随机段导致凭证号不可复算、不可排序。
 *   - LSR 号段被"订单收款"与"票务收入"两个业务域共用，仅靠时间戳+随机区分，
 *     跨域溯源困难，不符合凭证编号规范。
 *
 * 整改后：
 *   凭证号 = 业务域段前缀 + YYYYMMDD + '-' + 4 位日内连续序号
 *   例：TSR20261209-0003（票务收入第 3 号）、LRO20261209-0001（订单退款红冲第 1 号）
 *
 * 段前缀表：
 *   LSR 预约演出服务费收款（订单域收入）
 *   LRO 预约演出服务费退款红冲（订单域红字）
 *   TSR 剧院售票收入（票务域收入）
 *   TRO 剧院售票退款红冲（票务域红字）
 *   TAXL 税费计提
 *   STL  分账结算付款
 *   LTB  签约抽奖奖金（计提 / 付款）
 *   LED  人工凭证
 *
 * 并发安全：voucherNo 上有唯一索引，生成时逐个探测占用，冲突则顺延；
 *   极端并发下由数据库唯一约束最终兜底（调用方需捕获并重试）。
 */

const { nanoid } = require('nanoid');

const PREFIX = {
  BOOKING_RECEIPT: 'LSR',
  BOOKING_REFUND: 'LRO',
  TICKET_RECEIPT: 'TSR',
  TICKET_REFUND: 'TRO',
  TAX: 'TAXL',
  SETTLEMENT: 'STL',
  LOTTERY_BONUS: 'LTB',
  MANUAL: 'LED'
};

/** 业务域 → 收入/红冲段前缀 */
const DOMAIN_PREFIX = {
  booking_service: { receipt: PREFIX.BOOKING_RECEIPT, refund: PREFIX.BOOKING_REFUND },
  ticket: { receipt: PREFIX.TICKET_RECEIPT, refund: PREFIX.TICKET_REFUND }
};

const _ymd = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const p = n => String(n).padStart(2, '0');
  return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate());
};

/**
 * 生成凭证号
 * @param {object} client prisma 客户端（需支持 finLedgerV1.count / findUnique）
 * @param {string} kind PREFIX 中的键，如 'TICKET_RECEIPT'
 * @returns {Promise<string>} 如 TSR20261209-0003
 */
const generate = async (client, kind) => {
  const prefix = PREFIX[kind];
  if (!prefix) throw new Error(`未知的凭证段：${kind}`);
  const base = prefix + _ymd();
  let start = 0;
  try {
    start = await client.finLedgerV1.count({ where: { voucherNo: { startsWith: base } } });
  } catch (e) {
    start = 0;
  }
  for (let i = 0; i < 50; i++) {
    const no = base + '-' + String(start + 1 + i).padStart(4, '0');
    let exists = null;
    try {
      exists = await client.finLedgerV1.findUnique({ where: { voucherNo: no } });
    } catch (e) {
      exists = null;
    }
    if (!exists) return no;
  }
  // 极端并发兜底：退回随机后缀（唯一索引最终保证不重复）
  return base + '-' + nanoid(5).toUpperCase();
};

/** 按业务域 + 凭证类型取段前缀 */
const prefixFor = (bizDomain, voucherType) => {
  const m = DOMAIN_PREFIX[bizDomain] || DOMAIN_PREFIX.booking_service;
  if (voucherType === 'refund') return m.refund;
  if (voucherType === 'receipt') return m.receipt;
  return PREFIX.MANUAL;
};

module.exports = { PREFIX, DOMAIN_PREFIX, generate, prefixFor };
