'use strict';

/**
 * src/services/order-refund-sync.js
 * 订单域退款 → 退款单（order_refunds）+ 退款流水（fin_payments_v1, out）
 *            + 红字凭证（fin_ledger_v1, refund/debit）三单同事务原子联动。
 *
 * P0 修复背景：
 *   旧逻辑仅在订单转 refunded 时登记 OrderRefund，不生成 out 流水与红字凭证。
 *   结果 fin_payments 净额仍 > 0、台账收入凭证仍在 → 账实不符（虚增收入）。
 *
 * 入账规则（与订单收款 syncOrderPayments 对称）：
 *   1) 可退净额 = Σ(fin_payments where payType='in') - Σ(payType='out')，该订单维度；
 *   2) 退款额 = min(订单已收 paidAmount, 可退净额)，避免重复退款与超额退款；
 *   3) 退款额 <= 0 → 无凭证可冲，仅返回 noLedger（由调用方决定提示），绝不生成 0 元红冲；
 *   4) 已存在 out 流水 → 幂等返回 duplicated，不重复冲销。
 *
 * 凭证口径：
 *   voucherType='refund' / voucherCategory='演出收入' / debitAmount=退款额 / creditAmount=0
 *   cashFlowType='out' / cashFlowAmount=退款额 / status='draft'（自动凭证一律草稿，复核走财务接口）
 *   voucherNo 前缀 LRO（订单退款），与票务退款 LST 区分，便于对账溯源。
 *
 * 硬约束：
 *   - 三单同事务原子提交，杜绝"有退款单无红字凭证"的半成品；
 *   - 红字凭证受与收入凭证相同的 M-01 双人复核约束（maker != checker）；
 *   - 幂等：一单一笔红冲，重复触发不产生第二笔；
 *   - 任何异常由调用方 try/catch 隔离，不得回滚订单主流程。
 */
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const { audit } = require('./audit-service');
const { postJournalLines } = require('./finance-accounting');
const voucherNoSvc = require('./finance-voucher-no');
const categorySvc = require('./finance-category');

const EPS = 0.001;
const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const BIZ_DOMAIN = categorySvc.BIZ_DOMAINS.BOOKING; // booking_service
const DEFAULT_PAY_ACCOUNT = '平台收款账户';

/** 固定按东八区生成单号/凭证号，不依赖服务器时区（与 helpers._cnStamp 一致） */
const _stamp = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const p = n => String(n).padStart(2, '0');
  return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes());
};

const _code = (prefix, n) =>
  prefix +
  _stamp() +
  nanoid(n)
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '0');

/**
 * @param {object} order 订单行（至少含 id/orderNo/customerName/paidAmount）
 * @param {object} [opts]
 * @param {string} [opts.reason] 退款原因
 * @param {string} [opts.actor] 操作人账号 id
 * @param {string} [opts.channel] 退款渠道 cash/transfer/wechat/alipay/cheque
 * @param {string} [opts.refundNo] 外部指定退款单号（复用旧单时传入）
 * @param {object} [opts.ctx] 请求上下文，用于审计（可空）
 * @returns {Promise<{synced:number, duplicated?:boolean, noLedger?:boolean, refundAmount:number, net:number, refund?:object, payment?:object, ledger?:object}>}
 */
const refundOrderLedger = async (order, opts = {}) => {
  if (!order || !order.id) {
    return { synced: 0, refundAmount: 0, net: 0, noLedger: true };
  }
  const { reason = '', actor = 'system', channel = 'transfer', refundNo: givenNo = null, ctx = null } = opts;
  const orderId = order.id;

  // 幂等前置检查：已有 out 流水即视为已冲销（覆盖跨入口重复触发）
  const existingOut = await prisma.finPaymentV1.findFirst({ where: { orderId, payType: 'out' } });
  if (existingOut) {
    const linkedRefund = await prisma.orderRefund.findFirst({ where: { orderId, voucherNo: existingOut.voucherNo } });
    return {
      synced: 0,
      duplicated: true,
      refundAmount: Number(existingOut.amount || 0),
      net: 0,
      refund: linkedRefund || null,
      payment: existingOut,
      message: '该订单已生成退款流水，跳过重复红冲'
    };
  }

  // 计算该订单已入账未冲销净额
  const pays = await prisma.finPaymentV1.findMany({ where: { orderId } });
  let net = 0;
  for (const p of pays) {
    net += (p.payType === 'out' ? -1 : 1) * (Number(p.amount) || 0);
  }
  net = round2(net);
  const paid = round2(Math.max(0, Number(order.paidAmount) || 0));
  const refundAmt = round2(Math.min(paid > 0 ? paid : net, net));

  if (refundAmt <= EPS) {
    // 无可冲销金额：不生成任何凭证（禁止 0 元红冲污染台账）
    return {
      synced: 0,
      noLedger: true,
      refundAmount: 0,
      net,
      message: net <= EPS ? '订单无入账流水，无需红冲' : '订单已收金额为 0，无需红冲'
    };
  }

  const now = new Date();
  const payNo = _code('RFP', 6);
  const refundNo = givenNo || _code('RF', 5);
  const customerName = order.customerName || '';
  const payChannel = ['cash', 'transfer', 'wechat', 'alipay', 'cheque'].includes(channel) ? channel : 'transfer';
  const cat = categorySvc.resolve('booking_income', null);

  // 三单同事务原子提交
  const result = await prisma.$transaction(async tx => {
    // 事务内二次幂等：防止并发触发产生第二笔 out 流水
    const dup = await tx.finPaymentV1.findFirst({ where: { orderId, payType: 'out' } });
    if (dup) {
      return { synced: 0, duplicated: true, refundAmount: refundAmt, net, message: '并发重复触发，已跳过' };
    }
    // I-11：凭证号按业务域分段 + 日内连续序号（LRO20261209-0001）
    const voucherNo = await voucherNoSvc.generate(tx, 'BOOKING_REFUND');

    let refund;
    if (givenNo) {
      // 复用调用方（transition 旧逻辑）已登记的退款单，补齐凭证关联字段
      const old = await tx.orderRefund.findUnique({ where: { refundNo: givenNo } });
      if (old) {
        refund = await tx.orderRefund.update({
          where: { id: old.id },
          data: {
            amount: refundAmt,
            voucherNo,
            payNo,
            reason: reason || old.reason,
            status: 'confirmed',
            approvalStatus: 'approved',
            approvedAt: now,
            approvedBy: old.approvedBy || (actor === 'system' ? null : String(actor)),
            ts: BigInt(nowMs())
          }
        });
      }
    }
    if (!refund) {
      refund = await tx.orderRefund.create({
        data: {
          id: idByCtx('refund', 12, nanoid),
          orderId,
          refundNo,
          refundDate: now,
          refundChannel: payChannel,
          amount: refundAmt,
          reason: reason || null,
          status: 'confirmed',
          approvalStatus: 'approved',
          approvedAt: now,
          approvedBy: actor === 'system' ? null : String(actor),
          voucherNo,
          payNo,
          refundedAt: now,
          ts: BigInt(nowMs())
        }
      });
    }

    const payment = await tx.finPaymentV1.create({
      data: {
        id: idByCtx('pay', 12, nanoid),
        orderId,
        payNo,
        payDate: now,
        payChannel,
        payAccount: order.payAccount || DEFAULT_PAY_ACCOUNT,
        payType: 'out',
        amount: refundAmt,
        currency: 'CNY',
        receiverName: customerName || null,
        voucherNo,
        status: 'confirmed',
        bizDomain: BIZ_DOMAIN, // I-05：资金流水带业务域
        remark: '订单退款自动冲销（' + order.orderNo + '）' + (reason ? '：' + reason : ''),
        createdBy: actor,
        ts: BigInt(nowMs())
      }
    });

    // 红字凭证与 refund.ledgerId 互相绑定：先建凭证再回填退款单
    const ledger = await tx.finLedgerV1.create({
      data: {
        id: idByCtx('ledger', 12, nanoid),
        voucherNo,
        voucherDate: now,
        voucherType: 'refund',
        voucherCategory: cat.name,
        categoryCode: cat.code,
        bizDomain: BIZ_DOMAIN,
        summary: '订单退款红冲（' + order.orderNo + '）' + (customerName ? ' - ' + customerName : ''),
        orderId,
        relatedBatchId: null,
        debitAmount: refundAmt,
        creditAmount: 0,
        balanceAmount: 0,
        offsetAccount: null,
        cashFlowType: 'out',
        cashFlowAmount: refundAmt,
        status: 'draft',
        makerAccountId: actor === 'system' ? null : String(actor),
        madeAt: now,
        doubleCheckRequired: refundAmt >= 10000,
        isReconciled: false,
        remark: '退款单 ' + refund.refundNo + ' 自动生成；退款流水 ' + payNo + (reason ? '；原因：' + reason : ''),
        createdBy: actor,
        ts: BigInt(nowMs())
      }
    });
    await tx.orderRefund.update({ where: { id: refund.id }, data: { ledgerId: ledger.id } });

    // P0-2：红字凭证旁路生成复式分录（借 收入 / 贷 银行），失败隔离
    try {
      await postJournalLines(ledger, { bizType: BIZ_DOMAIN, actor }, tx);
    } catch (e) {
      console.error('[order-refund-sync] journal post failed:', e && e.message);
    }

    return {
      synced: 1,
      refundAmount: refundAmt,
      net,
      refund: { ...refund, ledgerId: ledger.id },
      payment,
      ledger
    };
  });

  if (result.synced === 1 && ctx) {
    try {
      await audit({
        ctx,
        module: 'finance',
        action: 'AUTO_REFUND_LEDGER_FROM_ORDER',
        targetId: result.ledger.id,
        detail: {
          orderNo: order.orderNo,
          voucherNo: result.ledger.voucherNo,
          payNo: result.payment.payNo,
          refundNo: result.refund.refundNo,
          amount: refundAmt
        }
      });
    } catch (e) {
      console.error('[order-refund-sync] audit failed:', e && e.message);
    }
  }
  return result;
};

/**
 * I-09：退款审批工作流 —— ① 提交退款申请（不落账）
 *
 * 与自动红冲路径（refundOrderLedger）的区别：本函数**只登记退款申请单**，
 *   不生成 out 流水、不生成红字凭证，账上钱不动；待财务审批通过后才执行落账。
 *
 * @param {object} order 订单行
 * @param {object} opts { reason, actor, channel, ctx }
 */
const requestRefund = async (order, opts = {}) => {
  if (!order || !order.id) {
    throw new Error('订单不存在');
  }
  const { reason = '', actor = 'system', channel = 'transfer', ctx = null } = opts;

  // 同一订单只允许一张待审批的退款单
  const pending = await prisma.orderRefund.findFirst({
    where: { orderId: order.id, approvalStatus: 'pending' }
  });
  if (pending) {
    return { created: false, refund: pending, message: '该订单已有待审批的退款申请' };
  }

  const pays = await prisma.finPaymentV1.findMany({ where: { orderId: order.id } });
  let net = 0;
  for (const p of pays) {
    net += (p.payType === 'out' ? -1 : 1) * (Number(p.amount) || 0);
  }
  net = round2(net);
  const paid = round2(Math.max(0, Number(order.paidAmount) || 0));
  const amount = round2(Math.min(paid > 0 ? paid : net, net));
  if (amount <= EPS) {
    throw new Error('该订单无可退金额，无法发起退款');
  }

  const now = new Date();
  const payChannel = ['cash', 'transfer', 'wechat', 'alipay', 'cheque'].includes(channel) ? channel : 'transfer';
  const refund = await prisma.orderRefund.create({
    data: {
      id: idByCtx('refund', 12, nanoid),
      orderId: order.id,
      refundNo: _code('RF', 5),
      refundDate: now,
      refundChannel: payChannel,
      amount,
      reason: reason || null,
      status: 'pending', // 未落账
      approvalStatus: 'pending', // 待审批
      approvedBy: null,
      ts: BigInt(nowMs())
    }
  });
  if (ctx) {
    try {
      await audit({
        ctx,
        module: 'finance',
        action: 'REFUND_REQUEST',
        targetId: refund.id,
        detail: { refundNo: refund.refundNo, orderNo: order.orderNo, amount }
      });
    } catch (e) {
      console.error('[order-refund-sync] audit failed (request):', e && e.message);
    }
  }
  return { created: true, refund, amount };
};

/**
 * I-09：② 审批通过 → 执行落账（复用 refundOrderLedger，三单同事务）
 */
const approveRefund = async (refundId, opts = {}) => {
  const { actor = 'system', reason = '', ctx = null } = opts;
  const refund = await prisma.orderRefund.findUnique({ where: { id: refundId } });
  if (!refund) {
    throw new Error('退款单不存在');
  }
  if (refund.approvalStatus === 'approved') {
    return { already: true, refund };
  }
  if (refund.approvalStatus === 'rejected') {
    throw new Error('该退款申请已驳回，不可再审批');
  }
  const order = await prisma.order.findUnique({ where: { id: refund.orderId } });
  if (!order) {
    throw new Error('订单不存在');
  }

  // 审批通过 → 走标准红冲链路（幂等：内部会检查已有 out 流水）
  const result = await refundOrderLedger(order, {
    reason: reason || refund.reason || '',
    actor,
    channel: refund.refundChannel || 'transfer',
    refundNo: refund.refundNo,
    ctx
  });
  const updated = await prisma.orderRefund.update({
    where: { id: refund.id },
    data: {
      approvalStatus: 'approved',
      approvedAt: new Date(),
      approvedBy: actor === 'system' ? null : String(actor),
      status: 'confirmed',
      ts: BigInt(nowMs())
    }
  });
  return { ...result, refund: updated, approved: true };
};

/**
 * I-09：③ 驳回（不落账，订单状态不变）
 */
const rejectRefund = async (refundId, opts = {}) => {
  const { actor = 'system', reason = '', ctx = null } = opts;
  if (!String(reason || '').trim()) {
    throw new Error('驳回原因必填');
  }
  const refund = await prisma.orderRefund.findUnique({ where: { id: refundId } });
  if (!refund) {
    throw new Error('退款单不存在');
  }
  if (refund.approvalStatus === 'approved') {
    throw new Error('该退款已审批并落账，不可驳回');
  }
  const updated = await prisma.orderRefund.update({
    where: { id: refundId },
    data: {
      approvalStatus: 'rejected',
      rejectedReason: String(reason).slice(0, 200),
      status: 'cancelled',
      approvedBy: actor === 'system' ? null : String(actor),
      approvedAt: new Date(),
      ts: BigInt(nowMs())
    }
  });
  if (ctx) {
    try {
      await audit({
        ctx,
        module: 'finance',
        action: 'REFUND_REJECT',
        targetId: refundId,
        detail: { refundNo: refund.refundNo, reason }
      });
    } catch (e) {
      console.error('[order-refund-sync] audit failed (reject):', e && e.message);
    }
  }
  return updated;
};

/** 待审批退款申请列表 */
const listPendingRefunds = async (opts = {}) => {
  const take = Math.min(200, Number(opts.pageSize) || 50);
  const skip = Math.max(0, (Number(opts.page) || 1) - 1) * take;
  const where = { approvalStatus: 'pending' };
  if (opts.orderId) where.orderId = opts.orderId;
  const [rows, total] = await Promise.all([
    prisma.orderRefund.findMany({ where, skip, take, orderBy: { refundDate: 'desc' } }),
    prisma.orderRefund.count({ where })
  ]);
  return { rows, total };
};

module.exports = { refundOrderLedger, requestRefund, approveRefund, rejectRefund, listPendingRefunds };
