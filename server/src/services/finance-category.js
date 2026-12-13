'use strict';

/**
 * src/services/finance-category.js
 * I-10：凭证分类受控值域化 —— 替代"自由文本 voucherCategory + 两套并存正则"
 *
 * 背景（问题）：
 *   整改前有两套互不相干的分类口径：
 *     ① services/finance-accounting.js: CATEGORY_MAP  —— 决定借贷科目
 *     ② controllers/finance.js: summary 内联正则     —— 决定成本分类统计
 *   二者正则不同、边界不同，分类统计与科目核算口径冲突；且 voucherCategory 为自由文本，
 *   错一个字符就落入 6001/6602 兜底科目。
 *
 * 本服务的定位：**全系统唯一的分类来源**（single source of truth）。
 *   - 分类有稳定编码（categoryCode），凭证落库时写 category_code；
 *   - 关键词匹配表固定、顺序明确（sortOrder 升序，先匹配先生效）；
 *   - 科目映射与成本分类桶都由同一份定义派生，不可能再分叉。
 *
 * 兼容性：内置字典与数据库表 fin_categories_v1 的初始化数据保持一致（见迁移 0016）。
 *   后台可查、可扩展；但**解析路径不依赖数据库**，避免账务关键路径因 DB 抖动失败。
 */

const prisma = require('../utils/prisma');

/** 成本分类桶（供 fin/summary 分类统计使用，与科目映射同源） */
const COST_BUCKETS = {
  ticket_income: 'ticketIncome',
  booking_income: 'bookingIncome',
  labor_cost: 'staffCost',
  prop_cost: 'propCost',
  travel_cost: 'travelCost',
  tax_surcharge: 'taxCost',
  settlement_pay: 'otherCost',
  other_income: 'otherIncome',
  other_expense: 'otherCost'
};

/**
 * 受控分类字典（内置权威副本）
 * type: income=收入类凭证 / expense=支出类凭证
 * incomeAccount / expenseAccount: 借贷方向使用的标准科目编码
 * keywords: 兼容历史自由文本，逗号分隔；按 sortOrder 升序匹配
 */
const CATEGORIES = [
  {
    code: 'ticket_income',
    name: '演出票务收入',
    type: 'income',
    incomeAccount: '600102',
    expenseAccount: '6602',
    keywords: ['票务', '演出票务收入', '票务收入'],
    bizDomain: 'ticket',
    sortOrder: 10
  },
  {
    code: 'booking_income',
    name: '演出服务收入',
    type: 'income',
    incomeAccount: '600101',
    expenseAccount: '6602',
    keywords: ['演出收入', '演出服务', '演出服务收入', '预约演出'],
    bizDomain: 'booking_service',
    sortOrder: 20
  },
  {
    code: 'labor_cost',
    name: '人员成本',
    type: 'expense',
    incomeAccount: '6051',
    expenseAccount: '660201',
    keywords: ['人员', '工资', '薪酬', '社保', '人员成本'],
    bizDomain: 'other',
    sortOrder: 30
  },
  {
    code: 'prop_cost',
    name: '道具设备',
    type: 'expense',
    incomeAccount: '6051',
    expenseAccount: '660203',
    keywords: ['道具', '设备', '服装', '道具设备'],
    bizDomain: 'other',
    sortOrder: 40
  },
  {
    code: 'travel_cost',
    name: '差旅杂费',
    type: 'expense',
    incomeAccount: '6051',
    expenseAccount: '660202',
    keywords: ['差旅', '交通', '杂费', '食宿', '差旅杂费'],
    bizDomain: 'other',
    sortOrder: 50
  },
  {
    code: 'tax_surcharge',
    name: '税金及附加',
    type: 'expense',
    incomeAccount: '6051',
    expenseAccount: '6403',
    keywords: ['税金', '附加', '税费', '税金及附加'],
    bizDomain: 'other',
    sortOrder: 60
  },
  {
    code: 'settlement_pay',
    name: '分账结算付款',
    type: 'expense',
    incomeAccount: '6051',
    expenseAccount: '2202', // 借 应付账款（冲减应付剧院分成）
    keywords: ['分账结算', '结算付款', '剧院结算'],
    bizDomain: 'ticket',
    sortOrder: 65
  },
  {
    code: 'lottery_bonus',
    name: '签约抽奖奖金支出',
    type: 'expense',
    incomeAccount: '6001',
    expenseAccount: '6602', // 借 管理费用（奖金支出）；计提时贷 2202 应付账款
    keywords: ['抽奖奖金', '签约抽奖', '奖金支出'],
    bizDomain: 'booking_service',
    sortOrder: 68
  },
  {
    code: 'other_income',
    name: '其他收入',
    type: 'income',
    incomeAccount: '6001',
    expenseAccount: '6602',
    keywords: ['其他收入', '其他'],
    bizDomain: 'other',
    sortOrder: 70
  },
  {
    code: 'other_expense',
    name: '其他支出',
    type: 'expense',
    incomeAccount: '6001',
    expenseAccount: '6602',
    keywords: [],
    bizDomain: 'other',
    sortOrder: 80
  }
];

const DEFAULT_INCOME = { code: '6001', name: '主营业务收入' };
const DEFAULT_EXPENSE = { code: '6602', name: '管理费用' };
const BANK_ACCOUNT = { code: '1002', name: '银行存款' };

const BY_CODE = new Map(CATEGORIES.map(c => [c.code, c]));

/** 按编码取分类；未知编码返回 null */
const byCode = code => BY_CODE.get(String(code || '')) || null;

/**
 * 按历史自由文本反查分类（兼容既有凭证）
 * 规则：按 sortOrder 升序，第一个关键词命中的生效；都没命中 → other_expense（兜底）
 */
const byText = text => {
  const cat = String(text || '').trim();
  if (!cat) return byCode('other_expense');
  for (const c of CATEGORIES) {
    if (c.keywords.some(k => cat.includes(k))) return c;
  }
  // 完全未命中：收入类文本按兜底收入，支出类按兜底支出
  return byCode('other_expense');
};

/**
 * 解析分类：优先用受控编码，其次用自由文本反查
 * @returns {{code:string,name:string,type:string,incomeAccount:string,expenseAccount:string,bizDomain:string,costBucket:string}}
 */
const resolve = (categoryCode, categoryText) => {
  const c = byCode(categoryCode) || byText(categoryText);
  return {
    code: c.code,
    name: c.name,
    type: c.type,
    incomeAccount: c.incomeAccount,
    expenseAccount: c.expenseAccount,
    bizDomain: c.bizDomain,
    costBucket: COST_BUCKETS[c.code] || 'otherCost'
  };
};

/**
 * 解析借贷两方科目（与历史 resolveAccounts 语义一致）
 *   receipt  收入：借 1002 银行存款 / 贷 收入科目
 *   refund   红冲：借 收入科目（冲减）/ 贷 1002 银行存款
 *   其它     支出：借 费用科目 / 贷 1002 银行存款
 */
const resolveAccounts = (categoryCode, categoryText, voucherType) => {
  const c = resolve(categoryCode, categoryText);
  if (voucherType === 'refund') {
    return {
      debit: { code: c.incomeAccount, name: c.name },
      credit: BANK_ACCOUNT
    };
  }
  if (voucherType === 'receipt') {
    return {
      debit: BANK_ACCOUNT,
      credit: { code: c.incomeAccount, name: c.name }
    };
  }
  return {
    debit: { code: c.expenseAccount, name: c.name },
    credit: BANK_ACCOUNT
  };
};

/** 成本分类桶（供 fin/summary 使用） */
const costBucketOf = (categoryCode, categoryText) => resolve(categoryCode, categoryText).costBucket;

/** 受控值域校验：返回 { ok, code, message } */
const validate = (categoryCode, categoryText) => {
  if (categoryCode) {
    if (BY_CODE.has(String(categoryCode))) return { ok: true, code: String(categoryCode) };
    return { ok: false, code: null, message: `未知分类编码 ${categoryCode}` };
  }
  const cat = String(categoryText || '').trim();
  if (!cat) return { ok: true, code: 'other_expense' };
  const hit = CATEGORIES.find(c => c.keywords.some(k => cat.includes(k)));
  if (hit) return { ok: true, code: hit.code };
  // 历史自由文本：允许但归入兜底分类，并提示改用编码
  return { ok: true, code: 'other_expense', fallback: true };
};

/** 从数据库读取字典（后台展示用；失败时回落到内置） */
const loadDictionary = async () => {
  try {
    const rows = await prisma.finCategoryV1.findMany({
      where: { status: 'active' },
      orderBy: { sortOrder: 'asc' }
    });
    if (!rows || !rows.length) return CATEGORIES;
    return rows.map(r => ({
      code: r.code,
      name: r.name,
      type: r.categoryType,
      incomeAccount: r.incomeAccount,
      expenseAccount: r.expenseAccount,
      keywords: String(r.keywords || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean),
      bizDomain: r.bizDomain,
      sortOrder: r.sortOrder
    }));
  } catch (e) {
    return CATEGORIES;
  }
};

/** 业务域常量（I-05） */
const BIZ_DOMAINS = {
  BOOKING: 'booking_service', // 预约演出服务费
  TICKET: 'ticket', // 剧院售票收入
  OTHER: 'other'
};

module.exports = {
  CATEGORIES,
  COST_BUCKETS,
  BIZ_DOMAINS,
  byCode,
  byText,
  resolve,
  resolveAccounts,
  costBucketOf,
  validate,
  loadDictionary
};
