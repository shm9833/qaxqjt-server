'use strict';

/**
 * src/services/finance-tax.js
 * P0-3 税费计提（销项增值税 + 税金及附加）
 *
 * 配置：税率存 settings 表（group='finance_tax'）：
 *   - VAT_OUTPUT_RATE      销项税率（%，默认 6，文化演出服务一般纳税人）
 *   - SURCHARGE_RATE       附加税率（%，城建+教育费附加+地方教育附加，默认 12）
 *   - TAX_EXEMPT_CATEGORIES 免税分类（逗号分隔，如"公益性演出"）
 *
 * 计提规则：
 *   - 基数 = 收入凭证贷方金额（含税口径需人工确认；本实现按"价税分离"：不含税额 = 含税额 / (1+税率)）
 *   - 销项税 = 不含税额 × 税率；附加税 = 销项税 × 附加税率
 *   - 幂等（I-02 修复）：三层保障
 *       ① 前置查询 idempotencyKey = `${voucherNo}:${taxType}`，命中直接跳过
 *       ② accrualNo / taxVoucherNo 改为"源凭证号 + 期间"确定性生成（不再含随机段）
 *       ③ 数据库唯一索引 idx_ftax_idem 兜底（并发场景）
 *     → 同一张收入凭证重复计提只会产生一条计提记录，销项税不会多计。
 *   - 每张收入凭证同步生成一张计提凭证 + 复式分录（借 税金及附加/贷 应交税费-销项税额）
 *
 * 失败隔离：计提异常不得回滚凭证主流程。
 */

const crypto = require('crypto');
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const { postJournalLines } = require('./finance-accounting');

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const EPS = 0.001;

const DEFAULTS = {
  // 默认 0 = 计提关闭。只有财务在后台显式配置税率后才启用，避免未授权自动改动财务数字。
  VAT_OUTPUT_RATE: 0,
  SURCHARGE_RATE: 12,
  TAX_EXEMPT_CATEGORIES: '公益性演出'
};

/** 读取税率配置（从 settings 表，缺省用默认值） */
const getConfig = async () => {
  const cfg = { ...DEFAULTS };
  const keys = Object.keys(DEFAULTS);
  const rows = await prisma.setting.findMany({ where: { key: { in: keys } } });
  for (const r of rows) {
    if (r.key === 'TAX_EXEMPT_CATEGORIES') {
      cfg[r.key] = r.value;
    } else {
      const n = Number(r.value);
      if (Number.isFinite(n) && n >= 0) cfg[r.key] = n;
    }
  }
  cfg.VAT_OUTPUT_RATE = Math.min(100, cfg.VAT_OUTPUT_RATE);
  cfg.SURCHARGE_RATE = Math.min(100, cfg.SURCHARGE_RATE);
  return cfg;
};

const _periodOf = d => {
  const dt = new Date(d);
  const p = n => String(n).padStart(2, '0');
  return dt.getFullYear() + '-' + p(dt.getMonth() + 1);
};

const _stamp = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const p = n => String(n).padStart(2, '0');
  return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes());
};

/** 幂等键：源凭证号 + 税种。同一张凭证同一税种只会成功计提一次。 */
const idempotencyKeyOf = (voucherNo, taxType) => `${voucherNo}:${taxType}`;

/**
 * 确定性编号：源凭证号 + 期间 → 稳定短哈希。
 * 不含随机段，因此重复调用会得到同一个 accrualNo / taxVoucherNo，
 * 配合唯一索引形成硬幂等（并发下第二方要么读到已有记录，要么撞唯一约束）。
 */
const _hash8 = s => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 8).toUpperCase();

/**
 * 对一张收入凭证计提税费
 * @param {object} voucher 收入凭证（含 id/voucherNo/voucherDate/voucherCategory/creditAmount/summary/createdBy）
 * @param {object} [opts] { actor, tx }
 * @returns {Promise<{synced:number, taxAmount?:number, accrualNo?:string, skipped?:string}>}
 */
const accrueForVoucher = async (voucher, opts = {}) => {
  if (!voucher || !voucher.voucherNo || Number(voucher.creditAmount || 0) <= 0) {
    return { synced: 0, skipped: 'not_income_voucher' };
  }
  const cfg = await getConfig();
  const exempt = String(cfg.TAX_EXEMPT_CATEGORIES || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (exempt.some(x => String(voucher.voucherCategory || '').includes(x))) {
    return { synced: 0, skipped: 'tax_exempt' };
  }

  const rate = Number(cfg.VAT_OUTPUT_RATE) / 100;
  const gross = round2(Number(voucher.creditAmount));
  const net = round2(gross / (1 + rate)); // 价税分离
  const vat = round2(gross - net); // 销项税 = 含税 - 不含税，避免尾差
  const surcharge = round2(vat * (Number(cfg.SURCHARGE_RATE) / 100));
  const totalTax = round2(vat + surcharge);
  if (totalTax <= EPS) {
    return { synced: 0, skipped: 'zero_tax' };
  }

  const taxType = 'vat_output';
  const period = _periodOf(voucher.voucherDate || new Date());
  const idemKey = idempotencyKeyOf(voucher.voucherNo, taxType);

  // ── 幂等层①：前置查询，已计提则直接跳过（已作废的计提单也保留幂等键，
  //    避免"作废后重复计提"绕过约束造成税额多计；如需重做须由财务显式处理）
  const existing = await prisma.finTaxAccrualV1.findFirst({
    where: { idempotencyKey: idemKey }
  });
  if (existing) {
    return {
      synced: 0,
      skipped: 'already_accrued',
      accrualNo: existing.accrualNo,
      taxAmount: Number(existing.taxAmount || 0),
      idempotencyKey: idemKey
    };
  }

  const actor = opts.actor || voucher.createdBy || 'system';
  const shortHash = _hash8(idemKey);
  const accrualNo = 'TAX' + period.replace('-', '') + '-' + shortHash;
  const taxVoucherNo = 'TAXL' + period.replace('-', '') + '-' + shortHash;

  const run = async client => {
    const accrual = await client.finTaxAccrualV1.create({
      data: {
        id: idByCtx('ftax', 12, nanoid),
        accrualNo,
        taxPeriod: period,
        taxType,
        baseAmount: net,
        taxRate: Number(cfg.VAT_OUTPUT_RATE),
        taxAmount: totalTax,
        voucherNo: voucher.voucherNo, // 源凭证号
        taxVoucherNo, // 计提凭证号
        ledgerId: voucher.id || null,
        idempotencyKey: idemKey,
        status: 'draft',
        remark: `含税收 ¥${gross}，不含税 ¥${net}，销项税 ¥${vat}，附加 ¥${surcharge}`,
        ts: BigInt(nowMs())
      }
    });

    // 计提凭证：借 税金及附加 6403（含附加）/ 贷 应交税费-销项税额 222101
    // 用凭证号 TAXL 前缀落 fin_ledger_v1（支出方向：debitAmount=totalTax）
    const taxLedger = await client.finLedgerV1.create({
      data: {
        id: idByCtx('ledger', 12, nanoid),
        voucherNo: taxVoucherNo,
        voucherDate: voucher.voucherDate || new Date(),
        voucherType: 'payment',
        voucherCategory: '税金及附加',
        summary: `税费计提（${period}）关联凭证 ${voucher.voucherNo}`,
        orderId: null,
        debitAmount: totalTax,
        creditAmount: 0,
        cashFlowType: null,
        cashFlowAmount: null,
        status: 'draft',
        makerAccountId: actor === 'system' ? null : String(actor),
        madeAt: new Date(),
        doubleCheckRequired: totalTax >= 10000,
        isReconciled: false,
        remark: `自动计提；基础凭证 ${voucher.voucherNo}；计提单 ${accrualNo}`,
        createdBy: actor,
        ts: BigInt(nowMs())
      }
    });
    await client.finTaxAccrualV1.update({
      where: { id: accrual.id },
      data: { taxVoucherNo, ledgerId: taxLedger.id }
    });

    // 复式分录（用自定义科目对：借 6403 / 贷 222101）
    try {
      const amount = totalTax;
      const line = (no, code, name, dr, cr) => ({
        id: idByCtx('fjline', 12, nanoid) + _stamp(),
        voucherNo: taxVoucherNo,
        ledgerId: taxLedger.id,
        lineNo: no,
        accountCode: code,
        accountName: name,
        summary: taxLedger.summary,
        debitAmount: dr,
        creditAmount: cr,
        bizType: 'tax_accrual',
        source: 'auto',
        ts: BigInt(nowMs())
      });
      await client.finJournalLineV1.create({ data: line(1, '6403', '税金及附加', amount, 0) });
      await client.finJournalLineV1.create({ data: line(2, '222101', '应交增值税-销项税额', 0, amount) });
    } catch (e) {
      console.error('[finance-tax] journal post failed:', e && e.message);
    }

    return { synced: 1, taxAmount: totalTax, accrualNo, vat, surcharge, baseAmount: net, idempotencyKey: idemKey };
  };

  // 有外部事务则并入；否则自开事务，保证"计提单 + 凭证"原子写入
  if (opts.tx) {
    return run(opts.tx);
  }
  try {
    return await prisma.$transaction(tx => run(tx));
  } catch (e) {
    // 并发重复计提：唯一索引拦截 → 视为幂等命中
    const msg = String((e && e.message) || '');
    if (/unique|UNIQUE constraint/i.test(msg)) {
      const again = await prisma.finTaxAccrualV1.findFirst({ where: { idempotencyKey: idemKey } });
      if (again) {
        return {
          synced: 0,
          skipped: 'already_accrued',
          accrualNo: again.accrualNo,
          taxAmount: Number(again.taxAmount || 0),
          idempotencyKey: idemKey
        };
      }
    }
    throw e;
  }
};

module.exports = { DEFAULTS, getConfig, accrueForVoucher, idempotencyKeyOf };
