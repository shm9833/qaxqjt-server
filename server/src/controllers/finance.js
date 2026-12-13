'use strict';

/**
 * src/controllers/finance.js —— 财务台账 CRUD + 月度汇总
 * GET    /v1/fin/ledger         台账列表（分页+keyword+voucherType+status+日期区间）
 * POST   /v1/fin/ledger         制单（voucherNo 自动生成）
 * GET    /v1/fin/ledger/:id     凭证详情
 * PATCH  /v1/fin/ledger/:id     修改
 * PATCH  /v1/fin/ledger/:id/void 作废（仅 checked 可作废；void=终态；留审计痕迹）
 * DELETE /v1/fin/ledger/:id     删除（仅 draft/reconciled=false 可删）
 * GET    /v1/fin/summary        月度汇总（收入/支出/分类/净利/利润率）
 *
 * 语义：creditAmount=收入（贷），debitAmount=支出（借）
 * 分类（voucherCategory）：演出收入/人员成本/道具设备/差旅杂费/其他
 */
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { success, created, noContent, parsePage, pagedSuccess } = require('../utils/response');
const { idByCtx, nowMs } = require('../config');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');
const categorySvc = require('../services/finance-category');
const voucherNoSvc = require('../services/finance-voucher-no');
const docLinkSvc = require('../services/fin-doc-link');

/**
 * I-11：人工凭证号走独立段 LED + 日内连续序号
 * 兼容旧调用方传入 voucherNo（此时尊重传入值）
 */
const _genVoucherNo = async client => voucherNoSvc.generate(client, 'MANUAL');

const list = async ctx => {
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const where = {};
  const kw = (ctx.query.keyword || '').trim();
  if (kw) {
    where.OR = [{ voucherNo: { contains: kw } }, { summary: { contains: kw } }, { offsetAccount: { contains: kw } }];
  }
  if (ctx.query.voucherType) {
    where.voucherType = ctx.query.voucherType;
  }
  if (ctx.query.voucherCategory) {
    where.voucherCategory = ctx.query.voucherCategory;
  }
  // v20261028 作废凭证（void=终态）不计入任何账目统计、不出现在任何数据展示页：
  // 列表默认始终排除 void；显式传 status 保留为审计查询入口（如 status=void 对账核查）
  if (ctx.query.status) {
    where.status = ctx.query.status;
  } else {
    where.status = { not: 'void' };
  }
  if (ctx.query.orderId) {
    where.orderId = ctx.query.orderId;
  }
  if (ctx.query.fromDate) {
    where.voucherDate = { gte: new Date(ctx.query.fromDate) };
  }
  if (ctx.query.toDate) {
    where.voucherDate = { ...(where.voucherDate || {}), lte: new Date(ctx.query.toDate) };
  }
  const [rows, total] = await Promise.all([
    prisma.finLedgerV1.findMany({
      where,
      skip,
      take,
      orderBy: { voucherDate: 'desc' }
    }),
    prisma.finLedgerV1.count({ where })
  ]);
  return pagedSuccess(ctx, rows, total, page, pageSize);
};

const create = async ctx => {
  const b = ctx.request.body;
  if (!b.summary) {
    throw new BusinessError('VALIDATION_ERROR', 'summary 必填');
  }
  const debit = Number(b.debitAmount) || 0;
  const credit = Number(b.creditAmount) || 0;
  if (debit <= 0 && credit <= 0) {
    throw new BusinessError('VALIDATION_ERROR', 'creditAmount（收入）与 debitAmount（支出）至少一项大于 0');
  }
  // I-10：分类受控值域化 —— 传入 categoryCode 时严格校验；只传自由文本时按固定关键词表反查，
  //   未命中归入兜底分类并回填 categoryCode，保证台账分类不再有"游离文本"。
  const catCheck = categorySvc.validate(b.categoryCode, b.voucherCategory);
  if (!catCheck.ok) {
    throw new BusinessError('VALIDATION_ERROR', catCheck.message);
  }
  const cat = categorySvc.resolve(catCheck.code, b.voucherCategory);
  const bizDomain = b.bizDomain || cat.bizDomain || categorySvc.BIZ_DOMAINS.OTHER;

  const voucherNo = b.voucherNo || (await _genVoucherNo(prisma));
  const row = await prisma.finLedgerV1.create({
    data: {
      id: b.id || idByCtx('ledger', 12, nanoid),
      voucherNo,
      voucherDate: b.voucherDate ? new Date(b.voucherDate) : new Date(),
      voucherType: b.voucherType || (credit > 0 ? 'receipt' : 'payment'),
      voucherCategory: b.voucherCategory || cat.name,
      categoryCode: cat.code,
      bizDomain,
      summary: b.summary,
      orderId: b.orderId || null,
      relatedBatchId: b.relatedBatchId || null,
      debitAmount: debit,
      creditAmount: credit,
      balanceAmount: b.balanceAmount != null ? Number(b.balanceAmount) : 0,
      offsetAccount: b.offsetAccount || null,
      cashFlowType: b.cashFlowType || null,
      cashFlowAmount: b.cashFlowAmount != null ? Number(b.cashFlowAmount) : null,
      // 安全：制单入口只允许落草稿，已复核状态必须由另一人经 PATCH 复核流转（M-15）
      status: 'draft',
      makerAccountId: ctx.state.user?.sub || null,
      madeAt: new Date(),
      doubleCheckRequired: b.doubleCheckRequired != null ? !!b.doubleCheckRequired : credit + debit >= 10000,
      remark: b.remark || null,
      createdBy: ctx.state.user?.sub || 'system',
      ts: BigInt(nowMs())
    }
  });
  await audit({
    ctx,
    module: 'finance',
    action: 'LEDGER_CREATE',
    targetId: row.id,
    detail: { no: row.voucherNo, credit, debit, categoryCode: cat.code, bizDomain }
  });
  // 业务单据关联：凭证带订单号 / 批次号时自动建立双向关联（失败不影响主流程）
  try {
    await docLinkSvc.autoFromVoucher(row, { actor: ctx.state.user?.sub || 'system' });
  } catch (e) {
    console.warn('[finance] doc link failed:', e && e.message);
  }
  return created(ctx, row);
};

const detail = async ctx => {
  const r = await prisma.finLedgerV1.findUnique({ where: { id: ctx.params.id } });
  if (!r) {
    throw new BusinessError('NOT_FOUND', '凭证不存在');
  }
  return success(ctx, r);
};

const update = async ctx => {
  const id = ctx.params.id;
  const b = ctx.request.body;
  const old = await prisma.finLedgerV1.findUnique({ where: { id } });
  if (!old) {
    throw new BusinessError('NOT_FOUND', '凭证不存在');
  }
  if (old.isReconciled) {
    throw new BusinessError('CONFLICT', '已对账凭证不允许修改');
  }
  if (old.status === 'void') {
    throw new BusinessError('CONFLICT', '已作废凭证不允许修改');
  }

  // 复核人仅可执行"提交复核"（status=checked）这一个动作，不得借 PATCH 改任何业务字段
  if (ctx.state.user?.role === 'finance_checker') {
    const extra = Object.keys(b).filter(k => k !== 'status');
    if (b.status !== 'checked' || extra.length > 0) {
      throw new BusinessError('FORBIDDEN', '复核账号仅可提交复核，不能修改凭证内容');
    }
  }

  const patch = {};
  ['voucherType', 'voucherCategory', 'summary', 'orderId', 'offsetAccount', 'cashFlowType', 'remark'].forEach(k => {
    if (b[k] !== undefined) {
      patch[k] = b[k];
    }
  });
  // I-10：修改分类时同步受控编码（受控值域校验，未知编码直接拒绝）
  if (b.categoryCode !== undefined || b.voucherCategory !== undefined) {
    const catCheck = categorySvc.validate(
      b.categoryCode,
      b.voucherCategory !== undefined ? b.voucherCategory : old.voucherCategory
    );
    if (!catCheck.ok) {
      throw new BusinessError('VALIDATION_ERROR', catCheck.message);
    }
    patch.categoryCode = catCheck.code;
    if (b.voucherCategory === undefined) {
      const cat = categorySvc.resolve(catCheck.code, null);
      patch.voucherCategory = cat.name;
    }
  }
  if (b.bizDomain !== undefined) {
    patch.bizDomain = b.bizDomain;
  }
  ['debitAmount', 'creditAmount', 'balanceAmount', 'cashFlowAmount'].forEach(k => {
    if (b[k] != null) {
      patch[k] = Number(b[k]);
    }
  });
  if (b.voucherDate) {
    patch.voucherDate = new Date(b.voucherDate);
  }
  // 状态机：仅允许 draft→checked 单向流转；其他状态值/回退一律拒绝
  const LEDGER_STATUS_FLOW = ['draft', 'checked'];
  if (b.status !== undefined) {
    if (!LEDGER_STATUS_FLOW.includes(b.status)) {
      throw new BusinessError('VALIDATION_ERROR', 'status 仅允许 draft / checked');
    }
    if (b.status === 'checked' && old.status !== 'draft') {
      throw new BusinessError('CONFLICT', '仅草稿状态凭证可提交复核');
    }
    if (b.status === 'draft' && old.status === 'checked') {
      throw new BusinessError('CONFLICT', '已复核凭证不可撤回为草稿');
    }
    patch.status = b.status;
  }
  if (patch.status === 'checked') {
    patch.checkerAccountId = ctx.state.user?.sub || null;
    patch.checkedAt = new Date();
    // M-01：任何角色（含 admin/super_admin）均不可复核自己制单的凭证；系统自动凭证（maker 为空）不受限
    if (old.makerAccountId && String(patch.checkerAccountId) === String(old.makerAccountId)) {
      throw new BusinessError('FORBIDDEN', '制单人不可复核自己制单的凭证，请由其他人员复核（M-01 双人复核）');
    }
  }
  patch.updatedAt = new Date();
  patch.ts = BigInt(nowMs());
  const row = await prisma.finLedgerV1.update({ where: { id }, data: patch });
  await audit({ ctx, module: 'finance', action: 'LEDGER_UPDATE', targetId: id, detail: Object.keys(patch) });
  return success(ctx, row);
};

const remove = async ctx => {
  const id = ctx.params.id;
  const old = await prisma.finLedgerV1.findUnique({ where: { id } });
  if (!old) {
    throw new BusinessError('NOT_FOUND', '凭证不存在');
  }
  if (old.isReconciled) {
    throw new BusinessError('CONFLICT', '已对账凭证不允许删除');
  }
  if (old.status === 'void') {
    throw new BusinessError('CONFLICT', '已作废凭证不可删除（保留审计痕迹）');
  }
  if (old.status !== 'draft') {
    throw new BusinessError('CONFLICT', '仅草稿状态凭证可删除，已复核凭证须走作废流程');
  }
  await prisma.finLedgerV1.delete({ where: { id } });
  await audit({ ctx, module: 'finance', action: 'LEDGER_DELETE', targetId: id, detail: { no: old.voucherNo } });
  return noContent(ctx);
};

/**
 * 作废凭证 PATCH /v1/fin/ledger/:id/void   body { reason }
 * 仅 super_admin/finance_admin；前置状态 checked（草稿请直接删除）；已对账不可作废。
 * 语义：status 落 'void' 终态（前端徽章「已作废」），保留凭证与 voidReason/voidedAt/voidedBy
 * 审计痕迹，不可再修改/删除；月度汇总（summary）排除 status=void，作废金额不计入收支。
 * 审计：LEDGER_VOID。
 */
const voidVoucher = async ctx => {
  const id = ctx.params.id;
  const b = ctx.request.body || {};
  const reason = String(b.reason || '').trim();
  if (reason.length < 2 || reason.length > 200) {
    throw new BusinessError('VALIDATION_ERROR', '作废原因必填（2-200 字）');
  }
  const old = await prisma.finLedgerV1.findUnique({ where: { id } });
  if (!old) {
    throw new BusinessError('NOT_FOUND', '凭证不存在');
  }
  if (old.isReconciled) {
    throw new BusinessError('CONFLICT', '已对账凭证不可作废（须先取消对账）');
  }
  if (old.status === 'void') {
    throw new BusinessError('CONFLICT', '凭证已作废，无需重复操作');
  }
  if (old.status !== 'checked') {
    throw new BusinessError('CONFLICT', '仅已复核凭证可作废（草稿凭证请直接删除）');
  }
  const row = await prisma.finLedgerV1.update({
    where: { id },
    data: {
      status: 'void',
      voidReason: reason,
      voidedAt: new Date(),
      voidedBy: ctx.state.user?.sub || null,
      updatedAt: new Date(),
      ts: BigInt(nowMs())
    }
  });
  await audit({
    ctx,
    module: 'finance',
    action: 'LEDGER_VOID',
    targetId: id,
    detail: { no: old.voucherNo, reason }
  });
  return success(ctx, row);
};

/**
 * 月度汇总 GET /v1/fin/summary?months=6[&confirmedOnly=1]
 * 返回近 N 个月：{ month, totalIncome, totalExpense, staffCost, propCost, travelCost, otherCost,
 *                 unconfirmedIncome, unconfirmedExpense, netProfit, margin, orderCount }
 * 口径（IF-1 修正 v20261102）：仅已复核（checked）凭证计入 totalIncome/totalExpense 及分类成本；
 * 草稿（draft）凭证金额单列 unconfirmedIncome/unconfirmedExpense 供核对，不混入确认收支；
 * confirmedOnly=1 时结果中完全不包含草稿数据；作废（void）任何口径下均排除。
 */
const summary = async ctx => {
  // 支持 year=YYYY（前端报表页传入）→ 取该年 12 个月；否则按 months 参数取近 N 个月
  const year = Number(ctx.query.year) || 0;
  const months = year ? 12 : Math.min(24, Math.max(1, Number(ctx.query.months) || 6));
  const confirmedOnly = ctx.query.confirmedOnly === '1' || ctx.query.confirmedOnly === 'true';
  const start = new Date();
  if (year) {
    start.setFullYear(year, 0, 1);
  } else {
    start.setDate(1);
    start.setMonth(start.getMonth() - (months - 1));
  }
  start.setHours(0, 0, 0, 0);

  const [ledgers, orderAgg] = await Promise.all([
    prisma.finLedgerV1.findMany({
      where: {
        voucherDate: { gte: start },
        status: confirmedOnly ? 'checked' : { not: 'void' } // 作废凭证不计入收支汇总
      },
      select: {
        voucherDate: true,
        voucherCategory: true,
        categoryCode: true,
        bizDomain: true,
        debitAmount: true,
        creditAmount: true,
        status: true
      }
    }),
    prisma.order.findMany({
      where: { orderDate: { gte: start } },
      select: { orderDate: true },
      orderBy: { orderDate: 'asc' }
    })
  ]);

  const bucket = {};
  const _key = d => {
    const dt = new Date(d);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
  };
  for (let i = 0; i < months; i++) {
    const d = new Date(start);
    d.setMonth(d.getMonth() + i);
    const k = _key(d);
    bucket[k] = {
      month: k,
      totalIncome: 0,
      totalExpense: 0,
      staffCost: 0,
      propCost: 0,
      travelCost: 0,
      taxCost: 0,
      ticketIncome: 0,
      bookingIncome: 0,
      otherIncome: 0,
      otherCost: 0,
      netProfit: 0,
      margin: 0,
      unconfirmedIncome: 0,
      unconfirmedExpense: 0,
      ticketDomainIncome: 0,
      bookingDomainIncome: 0,
      orderCount: 0
    };
  }
  ledgers.forEach(l => {
    const k = _key(l.voucherDate);
    if (!bucket[k]) {
      return;
    }
    // IF-1：草稿凭证未经复核，不计入确认收支/分类成本，单列 unconfirmed* 供核对
    if (l.status === 'draft') {
      bucket[k].unconfirmedIncome += Number(l.creditAmount || 0);
      bucket[k].unconfirmedExpense += Number(l.debitAmount || 0);
      return;
    }
    bucket[k].totalIncome += Number(l.creditAmount || 0);
    bucket[k].totalExpense += Number(l.debitAmount || 0);
    // I-10：分类桶与科目映射同源（finance-category），不再维护第二套正则
    const cat = categorySvc.resolve(l.categoryCode, l.voucherCategory);
    const bucketName = cat.costBucket;
    // 收入类分类取贷方发生额，支出类分类取借方发生额（口径与科目方向一致）
    const amt = cat.type === 'income' ? Number(l.creditAmount || 0) : Number(l.debitAmount || 0);
    if (bucketName in bucket[k]) {
      bucket[k][bucketName] += amt;
    } else {
      bucket[k].otherCost += amt;
    }
    // I-05：业务域维度（演出服务 vs 票务）
    const inc = Number(l.creditAmount || 0);
    if (l.bizDomain === 'ticket') {
      bucket[k].ticketDomainIncome += inc;
    } else if (l.bizDomain === 'booking_service') {
      bucket[k].bookingDomainIncome += inc;
    }
  });
  for (const o of orderAgg) {
    const k = _key(o.orderDate);
    if (bucket[k]) {
      bucket[k].orderCount += 1;
    }
  }
  const rows = Object.values(bucket).map(r => {
    r.netProfit = r.totalIncome - r.totalExpense;
    r.margin = r.totalIncome > 0 ? Number(((r.netProfit / r.totalIncome) * 100).toFixed(1)) : 0;
    r.totalIncome = Number(r.totalIncome.toFixed(2));
    r.totalExpense = Number(r.totalExpense.toFixed(2));
    r.unconfirmedIncome = Number(r.unconfirmedIncome.toFixed(2));
    r.unconfirmedExpense = Number(r.unconfirmedExpense.toFixed(2));
    r.netProfit = Number(r.netProfit.toFixed(2));
    return r;
  });
  return success(ctx, rows);
};

// 应收账款（v20261027 recv1027）：演出收入关联订单未付金额
// 口径：有效订单（排除 cancelled/refunded/draft）的 finalAmount - paidAmount > 0
// 返回：未付清订单明细 + 合计 + 全量 orderId→unpaid 映射（供台账凭证行展示关联订单未付余额）
const receivables = async ctx => {
  const orders = await prisma.order.findMany({
    where: { status: { notIn: ['cancelled', 'refunded', 'draft'] } },
    select: {
      id: true,
      orderNo: true,
      customerName: true,
      status: true,
      finalAmount: true,
      paidAmount: true,
      performanceStartDate: true,
      performanceEndDate: true
    }
  });
  const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const unpaidByOrderId = {};
  const items = [];
  let totalUnpaid = 0;
  for (const o of orders) {
    const finalAmount = round2(o.finalAmount);
    const paidAmount = round2(o.paidAmount);
    const unpaid = round2(finalAmount - paidAmount);
    unpaidByOrderId[o.id] = unpaid;
    if (unpaid > 0.005) {
      totalUnpaid += unpaid;
      items.push({
        orderId: o.id,
        orderNo: o.orderNo,
        customerName: o.customerName,
        status: o.status,
        finalAmount,
        paidAmount,
        unpaid,
        performanceStartDate: o.performanceStartDate,
        performanceEndDate: o.performanceEndDate
      });
    }
  }
  items.sort((a, b) => b.unpaid - a.unpaid);
  return success(ctx, {
    items,
    count: items.length,
    totalUnpaid: round2(totalUnpaid),
    unpaidByOrderId
  });
};

/**
 * GET /v1/fin/ledger/stale-drafts —— 草稿凭证长期未复核清单（告警 stale_draft 的处置入口）
 * 告警本身只说「有 N 张草稿超期未复核」，此前后台没有任何地方能直接复核，
 * 只能去台账逐条翻。这里按超期天数倒序列出，并给出可执行动作。
 * @query days 超期阈值（默认取告警规则 3 天），minAmount 金额下限
 */
const staleDrafts = async ctx => {
  const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const days = Math.max(1, Number(ctx.query.days) || 3);
  const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000);
  const where = { status: 'draft', createdAt: { lt: cutoff } };
  if (ctx.query.minAmount)
    where.OR = [
      { debitAmount: { gte: Number(ctx.query.minAmount) } },
      { creditAmount: { gte: Number(ctx.query.minAmount) } }
    ];
  const rows = await prisma.finLedgerV1.findMany({ where, orderBy: { createdAt: 'asc' }, take: 300 });
  const now = Date.now();
  const items = rows.map(r => ({
    id: r.id,
    voucherNo: r.voucherNo,
    voucherDate: r.voucherDate,
    voucherType: r.voucherType,
    voucherCategory: r.voucherCategory,
    summary: r.summary,
    debitAmount: r.debitAmount,
    creditAmount: r.creditAmount,
    doubleCheckRequired: r.doubleCheckRequired,
    createdBy: r.createdBy,
    createdAt: r.createdAt,
    staleDays: Math.floor((now - new Date(r.createdAt).getTime()) / 86400000)
  }));
  return success(ctx, {
    days,
    total: items.length,
    amountTotal: round2(items.reduce((s, r) => s + Number(r.debitAmount || 0) + Number(r.creditAmount || 0), 0)),
    items,
    actionEntry: '本清单「复核」按钮 → PATCH /v1/fin/ledger/:id {status:"checked"}；或勾选后批量复核'
  });
};

/**
 * POST /v1/fin/ledger/check-batch —— 批量提交复核（仅 draft → checked）
 * 逐条校验，失败项单独返回，不因一条失败影响其余。
 */
const checkBatch = async ctx => {
  const b = ctx.request.body || {};
  const ids = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 200) : [];
  if (!ids.length) throw new BusinessError('VALIDATION_ERROR', 'ids 不能为空');
  const rows = await prisma.finLedgerV1.findMany({ where: { id: { in: ids } } });
  const map = {};
  for (const r of rows) map[r.id] = r;
  const ok = [],
    failed = [];
  const checker = ctx.state.user?.sub || null;
  for (const id of ids) {
    const r = map[id];
    if (!r) {
      failed.push({ id, reason: '凭证不存在' });
      continue;
    }
    if (r.status === 'checked') {
      failed.push({ id, voucherNo: r.voucherNo, reason: '已是复核状态' });
      continue;
    }
    if (r.status === 'void') {
      failed.push({ id, voucherNo: r.voucherNo, reason: '已作废' });
      continue;
    }
    if (r.status !== 'draft') {
      failed.push({ id, voucherNo: r.voucherNo, reason: '状态不可复核' });
      continue;
    }
    try {
      const upd = await prisma.finLedgerV1.update({
        where: { id },
        data: { status: 'checked', checkerAccountId: checker, checkedAt: new Date(), ts: BigInt(nowMs()) }
      });
      ok.push({ id, voucherNo: upd.voucherNo });
    } catch (e) {
      failed.push({ id, voucherNo: r.voucherNo, reason: (e && e.message) || '更新失败' });
    }
  }
  await audit({
    ctx,
    module: 'finance',
    action: 'LEDGER_CHECK_BATCH',
    detail: { ok: ok.length, failed: failed.length, voucherNos: ok.map(o => o.voucherNo).slice(0, 50) }
  });
  // 注意：failed 数组与 failedCount 分开命名，避免同名键互相覆盖（历史缺陷）
  return success(ctx, { checked: ok.length, checkedCount: ok.length, failedCount: failed.length, ok, failed });
};

module.exports = { list, create, detail, update, remove, voidVoucher, summary, receivables, staleDrafts, checkBatch };
