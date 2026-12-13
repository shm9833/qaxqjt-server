'use strict';

/**
 * src/services/fin-doc-link.js —— 业务单据 ↔ 财务凭证 关联
 * ---------------------------------------------------------------------------
 * 现状问题：凭证上有 order_id 字段，但
 *   ① 支出凭证（payment/adjustment）多数由后台手工录入，order_id 常为空；
 *   ② 结算单、抽奖派息等业务单据与凭证只靠 related_batch_id 隐式约定，无统一索引；
 *   ③ 从订单页看不到「这笔业务产生了哪些凭证」，从凭证也回不到业务单据。
 *
 * 本模块建立显式关联表 fin_doc_links_v1（voucher_no + doc_type + doc_no 唯一）：
 *   - 自动：凭证落库/分录生成时按 orderId / relatedBatchId 反查业务单号，自动写关联
 *   - 手工：允许补充关联（备注说明），支持解除
 *   - 双向查询：按单据查凭证、按凭证查单据
 *
 * doc_type 取值：order / appointment / settlement / payout / refund / other
 */

const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');

const DOC_TYPES = {
  order: '演出订单',
  appointment: '预约单',
  settlement: '分账结算单',
  payout: '抽奖派息',
  refund: '退款单',
  other: '其他单据'
};

/** related_batch_id 前缀 → 单据类型（与各业务模块的幂等键约定保持一致） */
const BATCH_PREFIX = [
  { re: /^LOTTERY_AWARD[-_:]?/i, type: 'payout' },
  { re: /^LOTTERY_PAID[-_:]?/i, type: 'payout' },
  { re: /^SETTLE[-_:]?/i, type: 'settlement' },
  { re: /^REFUND[-_:]?/i, type: 'refund' },
  { re: /^ORDER[-_:]?/i, type: 'order' },
  { re: /^APPT[-_:]?/i, type: 'appointment' }
];

function normalizeType(t) {
  const k = String(t || '')
    .trim()
    .toLowerCase();
  if (DOC_TYPES[k]) return k;
  const e = new Error(`docType 必须是 ${Object.keys(DOC_TYPES).join(' / ')}`);
  e.code = 'VALIDATION_ERROR';
  throw e;
}

/** 建立单条关联（幂等：唯一键冲突视为已关联） */
async function link(data) {
  const voucherNo = String((data && data.voucherNo) || '').trim();
  const docNo = String((data && data.docNo) || '').trim();
  if (!voucherNo) {
    const e = new Error('voucherNo 必填');
    e.code = 'VALIDATION_ERROR';
    throw e;
  }
  if (!docNo) {
    const e = new Error('docNo 必填');
    e.code = 'VALIDATION_ERROR';
    throw e;
  }
  const docType = normalizeType(data.docType);
  const exists = await prisma.finDocLinkV1.findFirst({ where: { voucherNo, docType, docNo } });
  if (exists) return { ok: true, duplicated: true, link: exists };
  const row = await prisma.finDocLinkV1.create({
    data: {
      id: idByCtx('fdoc', 12, nanoid),
      voucherNo,
      ledgerId: data.ledgerId || null,
      docType,
      docNo,
      relation: data.relation === 'related' ? 'related' : 'source',
      remark: data.remark ? String(data.remark).slice(0, 200) : null,
      createdBy: data.actor || 'system',
      ts: BigInt(nowMs())
    }
  });
  return { ok: true, duplicated: false, link: row };
}

/** 解除关联 */
async function unlink(id) {
  const row = await prisma.finDocLinkV1.findUnique({ where: { id: String(id) } });
  if (!row) {
    const e = new Error('关联不存在');
    e.code = 'NOT_FOUND';
    throw e;
  }
  await prisma.finDocLinkV1.delete({ where: { id: row.id } });
  return { ok: true };
}

/** 按单据查凭证（返回凭证摘要，方便后台直接展示） */
async function listByDoc(docType, docNo) {
  const type = normalizeType(docType);
  const links = await prisma.finDocLinkV1.findMany({
    where: { docType: type, docNo: String(docNo) },
    orderBy: { createdAt: 'desc' }
  });
  if (!links.length) return { docType: type, docNo: String(docNo), items: [] };
  const nos = Array.from(new Set(links.map(l => l.voucherNo)));
  const vouchers = await prisma.finLedgerV1.findMany({ where: { voucherNo: { in: nos } } });
  const map = {};
  for (const v of vouchers) map[v.voucherNo] = v;
  const items = links.map(l => {
    const v = map[l.voucherNo];
    return {
      linkId: l.id,
      voucherNo: l.voucherNo,
      relation: l.relation,
      remark: l.remark,
      createdAt: l.createdAt,
      voucher: v
        ? {
            id: v.id,
            voucherDate: v.voucherDate,
            voucherType: v.voucherType,
            voucherCategory: v.voucherCategory,
            summary: v.summary,
            debitAmount: v.debitAmount,
            creditAmount: v.creditAmount,
            status: v.status,
            orderId: v.orderId
          }
        : null
    };
  });
  return { docType: type, docNo: String(docNo), items };
}

/** 按凭证查单据 */
async function listByVoucher(voucherNo) {
  const links = await prisma.finDocLinkV1.findMany({
    where: { voucherNo: String(voucherNo) },
    orderBy: { createdAt: 'asc' }
  });
  return links.map(l => ({
    linkId: l.id,
    docType: l.docType,
    docTypeLabel: DOC_TYPES[l.docType] || l.docType,
    docNo: l.docNo,
    relation: l.relation,
    remark: l.remark
  }));
}

/**
 * 自动关联：凭证落库后调用
 *   orderId 存在 → 查订单号写 order 关联
 *   relatedBatchId 命中前缀 → 提取单号写对应类型
 * 失败一律吞掉（关联不是主流程的必要条件）
 */
async function autoFromVoucher(voucher, opts = {}) {
  const out = [];
  try {
    if (!voucher || !voucher.voucherNo) return out;
    if (voucher.orderId) {
      const ord = await prisma.order.findUnique({ where: { id: String(voucher.orderId) }, select: { orderNo: true } });
      if (ord && ord.orderNo) {
        const r = await link({
          voucherNo: voucher.voucherNo,
          ledgerId: voucher.id,
          docType: 'order',
          docNo: ord.orderNo,
          relation: 'source',
          actor: opts.actor
        });
        if (!r.duplicated) out.push({ docType: 'order', docNo: ord.orderNo });
      }
    }
    const batch = String(voucher.relatedBatchId || '');
    if (batch) {
      for (const p of BATCH_PREFIX) {
        if (!p.re.test(batch)) continue;
        const no = batch.replace(p.re, '').trim();
        if (!no) break;
        const r = await link({
          voucherNo: voucher.voucherNo,
          ledgerId: voucher.id,
          docType: p.type,
          docNo: no,
          relation: 'related',
          actor: opts.actor
        });
        if (!r.duplicated) out.push({ docType: p.type, docNo: no });
        break;
      }
    }
  } catch (e) {
    // 关联失败不影响凭证主流程，交由后台「关联补建」按钮兜底
  }
  return out;
}

/**
 * 补建：扫描已有凭证，把还没关联的按 orderId / relatedBatchId 补齐
 * @returns {Promise<{scanned:number, linked:number, skipped:number}>}
 */
async function backfill(opts = {}) {
  const limit = Math.min(1000, Number(opts.limit) || 200);
  const nos = await prisma.finDocLinkV1.findMany({ select: { voucherNo: true } });
  const linkedSet = new Set(nos.map(r => r.voucherNo));
  const vouchers = await prisma.finLedgerV1.findMany({
    where: {
      OR: [{ orderId: { not: null } }, { relatedBatchId: { not: null } }],
      status: { not: 'void' }
    },
    orderBy: { createdAt: 'desc' },
    take: limit * 2
  });
  let scanned = 0,
    linked = 0,
    skipped = 0;
  for (const v of vouchers) {
    if (scanned >= limit) break;
    scanned++;
    if (linkedSet.has(v.voucherNo)) {
      skipped++;
      continue;
    }
    const created = await autoFromVoucher(v, { actor: opts.actor || 'backfill' });
    if (created.length) linked++;
    else skipped++;
  }
  return { scanned, linked, skipped };
}

/** 关联总览：按单据类型统计，用于后台一眼看出关联覆盖率 */
async function coverage() {
  const rows = await prisma.finDocLinkV1.groupBy({ by: ['docType'], _count: { _all: true } });
  const out = {};
  for (const k of Object.keys(DOC_TYPES)) out[k] = { label: DOC_TYPES[k], count: 0 };
  for (const r of rows) {
    if (!out[r.docType]) out[r.docType] = { label: r.docType, count: 0 };
    out[r.docType].count = r._count._all;
  }
  const [withOrder, total] = await Promise.all([
    prisma.finLedgerV1.count({ where: { orderId: { not: null }, status: { not: 'void' } } }),
    prisma.finLedgerV1.count({ where: { status: { not: 'void' } } })
  ]);
  return { byType: out, vouchersWithOrder: withOrder, vouchersTotal: total };
}

module.exports = {
  DOC_TYPES,
  normalizeType,
  link,
  unlink,
  listByDoc,
  listByVoucher,
  autoFromVoucher,
  backfill,
  coverage
};
