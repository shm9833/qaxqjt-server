'use strict';

/**
 * src/services/finance-accounting.js
 * P0-2 会计科目体系 + 复式分录生成（兼容增量）
 *
 * 设计原则：
 *   1) 不改变 FinLedgerV1 单边流水与 /v1/fin/summary 既有统计口径；
 *   2) 每张凭证在其创建事务内旁路生成一对复式分录（借方 = 贷方，金额守恒），
 *      使系统具备标准会计科目维度，可用于试算平衡/科目余额表；
 *   3) 科目映射基于 voucherCategory 文本 → 标准科目编码，未命中归"其他"；
 *   4) 幂等：按 (voucherNo, lineNo) 唯一约束，重复调用不产生重复分录；
 *   5) 失败隔离：分录生成异常不得回滚凭证主流程，记录错误由对账兜底。
 *
 * 会计恒等式：资产 = 负债 + 所有者权益 + (收入 − 费用)
 * 分录方向：
 *   - 收入凭证(receipt)：借 1002 银行存款 / 贷 6001 主营业务收入（明细科目按 category）
 *   - 支出凭证(payment)：借 费用类科目（按 category）/ 贷 1002 银行存款
 *   - 红字凭证(refund)：借 6001 主营业务收入（冲减）/ 贷 1002 银行存款
 */

const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const categorySvc = require('./finance-category');

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * 科目编码映射表：voucherCategory 文本 → 收入/费用科目编码
 * I-10：分类定义已统一收敛到 finance-category.js（受控编码 + 固定关键词表）。
 * 此处保留 CATEGORY_MAP 导出仅为兼容既有引用，判定逻辑与 finance-category 单一来源一致。
 */
const CATEGORY_MAP = categorySvc.CATEGORIES.map(c => ({
  test: new RegExp(c.keywords.length ? c.keywords.join('|') : '(?!)'),
  income: c.incomeAccount,
  expense: c.expenseAccount,
  label: c.name,
  code: c.code
}));

const DEFAULT_INCOME = { code: '6001', name: '主营业务收入' };
const DEFAULT_EXPENSE = { code: '6602', name: '管理费用' };
const BANK_ACCOUNT = { code: '1002', name: '银行存款' };

/**
 * 根据凭证分类与类型，解析借贷两方的科目
 * 优先使用受控编码 categoryCode；无编码时按固定关键词表反查历史自由文本。
 * @returns {{debit:{code,name}, credit:{code,name}}}
 */
const resolveAccounts = (voucherCategory, voucherType, categoryCode) => {
  return categorySvc.resolveAccounts(categoryCode, voucherCategory, voucherType);
};

/**
 * 为一张凭证生成复式分录（借方行 + 贷方行），金额守恒。
 * @param {object} voucher 凭证行（含 id/voucherNo/voucherType/voucherCategory/debitAmount/creditAmount/summary/createdBy）
 * @param {object} [opts] { summary, bizType, actor }
 * @param {object} [tx] 可选：已有事务客户端（传入则在调用方事务内执行，不另开事务）
 * @returns {Promise<{synced:number, lines?:object[], duplicated?:boolean, amount:number}>}
 */
const postJournalLines = async (voucher, opts = {}, tx = null) => {
  if (!voucher || !voucher.voucherNo) {
    return { synced: 0, amount: 0 };
  }
  const client = tx || prisma;
  const amount = round2(Number(voucher.creditAmount || 0) > 0 ? voucher.creditAmount : voucher.debitAmount || 0);
  if (amount <= 0) {
    return { synced: 0, amount: 0 };
  }

  // 幂等：已存在该凭证的 1 号分录则跳过
  const exists = await client.finJournalLineV1.findFirst({
    where: { voucherNo: voucher.voucherNo, lineNo: 1 }
  });
  if (exists) {
    return { synced: 0, duplicated: true, amount };
  }

  const accounts = resolveAccounts(voucher.voucherCategory, voucher.voucherType, voucher.categoryCode);
  const summary = opts.summary || voucher.summary || '';
  const bizType = opts.bizType || voucher.bizDomain || null;
  const actor = opts.actor || voucher.createdBy || 'system';
  const stamp = () => {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    const p = n => String(n).padStart(2, '0');
    return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes());
  };

  const line = (lineNo, acc, debit, credit) => ({
    id: idByCtx('fjline', 12, nanoid) + stamp(),
    voucherNo: voucher.voucherNo,
    ledgerId: voucher.id || null,
    lineNo,
    accountCode: acc.code,
    accountName: acc.name,
    summary,
    debitAmount: debit,
    creditAmount: credit,
    bizType,
    source: 'auto',
    ts: BigInt(nowMs())
  });

  // 借方行 + 贷方行，金额相等（守恒）
  const lines = [line(1, accounts.debit, amount, 0), line(2, accounts.credit, 0, amount)];
  const created = [];
  for (const data of lines) {
    created.push(await client.finJournalLineV1.create({ data }));
  }
  return { synced: 1, amount, lines: created };
};

/**
 * 试算平衡：按科目汇总借方/贷方发生额，校验总额相等
 * @returns {Promise<{rows:Array, totalDebit:number, totalCredit:number, balanced:boolean}>}
 */
const trialBalance = async (opts = {}) => {
  const where = {};
  if (opts.fromDate || opts.toDate) {
    where.createdAt = {};
    if (opts.fromDate) where.createdAt.gte = new Date(opts.fromDate);
    if (opts.toDate) where.createdAt.lte = new Date(opts.toDate);
  }
  const rows = await prisma.finJournalLineV1.findMany({ where });
  const byAccount = {};
  for (const r of rows) {
    const key = r.accountCode;
    if (!byAccount[key]) {
      byAccount[key] = { accountCode: key, accountName: r.accountName, debit: 0, credit: 0 };
    }
    byAccount[key].debit += Number(r.debitAmount || 0);
    byAccount[key].credit += Number(r.creditAmount || 0);
  }
  const list = Object.values(byAccount).map(r => ({
    ...r,
    debit: round2(r.debit),
    credit: round2(r.credit)
  }));
  const totalDebit = round2(list.reduce((s, r) => s + r.debit, 0));
  const totalCredit = round2(list.reduce((s, r) => s + r.credit, 0));
  return { rows: list, totalDebit, totalCredit, balanced: Math.abs(totalDebit - totalCredit) <= 0.01 };
};

/** 科目余额表（按科目方向计算余额） */
const accountBalances = async (opts = {}) => {
  const tb = await trialBalance(opts);
  const accounts = await prisma.finAccountV1.findMany({ where: { status: 'active' } });
  const dirMap = {};
  for (const a of accounts) dirMap[a.accountCode] = a.direction;
  const rows = tb.rows.map(r => {
    const dir = dirMap[r.accountCode] || 'debit';
    return {
      ...r,
      direction: dir,
      balance: dir === 'debit' ? round2(r.debit - r.credit) : round2(r.credit - r.debit)
    };
  });
  return { rows, totalDebit: tb.totalDebit, totalCredit: tb.totalCredit, balanced: tb.balanced };
};

module.exports = { CATEGORY_MAP, resolveAccounts, postJournalLines, trialBalance, accountBalances };
