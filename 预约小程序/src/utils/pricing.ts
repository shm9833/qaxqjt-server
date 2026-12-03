/**
 * 演出预约阶梯计价（纯函数，与网页端 js/app.js 的 PricingEngine 一比一对齐）
 * 规则（1天2场，按天逐档）：
 *   - 单场标准价 5500 元
 *   - 一档 1-6 场（1-3天）：5500/场，杂费全额
 *   - 二档 7-8 场（4天）：5500/场，杂费全额
 *   - 三档 9-10 场（5天）：5500/场，杂费全额
 *   - 四档 11-12 场（6天）：5500/场，运输费/生活费减免 50%
 *   - 五档 13 场起（6天以上）：5050/场（每天10100），运输费/生活费减免 50%
 *   - 运输费 2000 元/次；生活费 1000 元/天；天数 = ceil(场次 / 2)
 *   - 费用约定：手填运输费/生活费按约定实付（不再乘档位系数）；甲方包干时生活费不计入总金额
 */

export interface PricingMiscOverride {
  /** 约定的运输费（元），null/undefined 表示按档位标准自动估算 */
  transportFee?: number | null
  /** 约定的生活费（元），null/undefined 表示按档位标准自动估算 */
  livingFee?: number | null
  /** 生活费由甲方包干（不计入总金额） */
  livingWaived?: boolean
}

export interface PricingTier {
  min: number
  max: number
  name: string
  /** 折扣系数（1 = 不打折） */
  discount: number
  /** 杂费收取比例（1 = 全额，0.5 = 减免50%） */
  miscFactor: number
  desc: string
}

export interface PricingBreakdownRow {
  label: string
  value: string
  highlight?: boolean
}

export interface PricingResult {
  shows: number
  days: number
  tier: PricingTier & { discountText: string; waiveMisc: boolean }
  pricePerShow: number
  standardTotal: number
  transportFee: number
  livingFee: number
  livingWaived: boolean
  manualMisc: boolean
  miscFee: number
  discountAmount: number
  discountedTotal: number
  finalTotal: number
  savedAmount: number
  breakdown: PricingBreakdownRow[]
}

export const STANDARD_PRICE_PER_SHOW = 5500
export const TRANSPORT_FEE = 2000
export const LIVING_FEE_PER_DAY = 1000
export const MAX_SHOWS = 366
export const MIN_SHOWS = 1
const MAX_PRICE = 99999999

export const TIERS: PricingTier[] = [
  {
    min: 1,
    max: 6,
    name: '一档（1-3天）',
    discount: 1.0,
    miscFactor: 1,
    desc: '5500/场 · 1天2场，1-3天（2-6场），运输费/生活费另计'
  },
  {
    min: 7,
    max: 8,
    name: '二档（4天）',
    discount: 1.0,
    miscFactor: 1,
    desc: '5500/场 · 4天8场，运输费/生活费另计'
  },
  {
    min: 9,
    max: 10,
    name: '三档（5天）',
    discount: 1.0,
    miscFactor: 1,
    desc: '5500/场 · 5天10场，运输费/生活费另计'
  },
  {
    min: 11,
    max: 12,
    name: '四档（6天）',
    discount: 1.0,
    miscFactor: 0.5,
    desc: '5500/场 · 11-12场（6天）=66000，运输费/生活费减免50%'
  },
  {
    min: 13,
    max: Infinity,
    name: '五档（6天以上）',
    discount: 101 / 110,
    miscFactor: 0.5,
    desc: '5050/场（每天10100） · 6天以上，运输费/生活费减免50%'
  }
]

/** 金额格式化：保留两位并添加千分位（与网页 Utils.formatMoney 一致） */
export function formatMoney(num: number): string {
  const n = Number(num) || 0
  const rounded = Math.round(n * 100) / 100
  return rounded.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** 金额转「分」整数，避免浮点累积误差 */
export function toCents(num: number): number {
  const n = Number(num) || 0
  return Math.round(n * 100)
}

function centRound(num: number): number {
  return Math.round((Number(num) || 0) * 100) / 100
}

function clampShows(shows: number): number {
  const n = parseInt(String(shows), 10)
  if (!isFinite(n) || isNaN(n)) return MIN_SHOWS
  return Math.max(MIN_SHOWS, Math.min(MAX_SHOWS, n))
}

export function getTier(shows: number): PricingTier {
  const n = clampShows(shows)
  for (let i = 0; i < TIERS.length; i += 1) {
    const tier = TIERS[i]
    if (n >= tier.min && n <= tier.max) return tier
  }
  return TIERS[0]
}

/** 折扣折数文本：先 *100 取整再 /10，避免 0.07*10 浮点漂移（与网页一致） */
function toDiscountText(discountRatio: number): string {
  const r = Number(discountRatio)
  const safe = isFinite(r) && !isNaN(r) ? r : 0
  const timesTen = Math.round(safe * 1000) / 100
  return timesTen.toFixed(1) + '折'
}

/**
 * 计算完整价格方案
 * @param shows 场次数量
 * @param customPrice 自定义单场价格（预留，传 undefined 使用标准价）
 * @param miscOverride 费用约定覆盖
 */
export function calculatePricing(
  shows: number,
  customPrice?: number,
  miscOverride?: PricingMiscOverride | null
): PricingResult {
  const n = clampShows(shows)

  let pricePerShow: number
  const rawCustomPrice = Number(customPrice)
  if (customPrice === undefined || customPrice === null || String(customPrice) === '') {
    pricePerShow = STANDARD_PRICE_PER_SHOW
  } else if (!isFinite(rawCustomPrice) || isNaN(rawCustomPrice) || rawCustomPrice <= 0) {
    pricePerShow = STANDARD_PRICE_PER_SHOW
  } else {
    pricePerShow = Math.min(MAX_PRICE, rawCustomPrice)
  }
  pricePerShow = centRound(pricePerShow)

  const rawTier = getTier(n)
  let tierDiscount = Number(rawTier.discount)
  if (!isFinite(tierDiscount) || isNaN(tierDiscount)) tierDiscount = 1
  tierDiscount = Math.max(0, Math.min(1, tierDiscount))

  const tier = {
    ...rawTier,
    discount: tierDiscount,
    discountText: toDiscountText(tierDiscount),
    waiveMisc: rawTier.miscFactor < 1
  }

  const days = Math.max(1, Math.ceil(n / 2))
  const livingFeeStd = LIVING_FEE_PER_DAY * days

  const pricePerShowCents = toCents(pricePerShow)
  const standardCents = pricePerShowCents * n

  const agm = miscOverride && typeof miscOverride === 'object' ? miscOverride : null
  const hasTransport =
    !!agm &&
    agm.transportFee !== undefined &&
    agm.transportFee !== null &&
    String(agm.transportFee) !== '' &&
    isFinite(Number(agm.transportFee)) &&
    Number(agm.transportFee) >= 0
  const waived = !!(agm && agm.livingWaived)
  const hasLiving =
    !!agm &&
    !waived &&
    agm.livingFee !== undefined &&
    agm.livingFee !== null &&
    String(agm.livingFee) !== '' &&
    isFinite(Number(agm.livingFee)) &&
    Number(agm.livingFee) >= 0

  const agmTransport = hasTransport ? Number(agm!.transportFee) : null
  const agmLiving = hasLiving ? Number(agm!.livingFee) : null
  const manualMisc = hasTransport || waived || hasLiving

  const transportCents =
    agmTransport !== null ? toCents(agmTransport) : Math.round(toCents(TRANSPORT_FEE) * tier.miscFactor)
  const livingCents = waived
    ? 0
    : agmLiving !== null
      ? toCents(agmLiving)
      : Math.round(toCents(livingFeeStd) * tier.miscFactor)
  const miscCents = Math.max(0, transportCents) + Math.max(0, livingCents)

  const oneMinusDiscount = Math.max(0, Math.min(1, 1 - tierDiscount))
  const discountCents = Math.max(
    0,
    Math.min(standardCents, Math.round(standardCents * oneMinusDiscount))
  )
  const discountedCents = standardCents - discountCents
  const finalCents = discountedCents + miscCents
  const savedCents = standardCents + toCents(TRANSPORT_FEE) + toCents(livingFeeStd) - finalCents

  const standardTotal = centRound(standardCents / 100)
  const transportFee = centRound(transportCents / 100)
  const livingFee = centRound(livingCents / 100)
  const discountAmount = centRound(discountCents / 100)
  const discountedTotal = centRound(discountedCents / 100)
  const finalTotal = centRound(Math.max(0, finalCents / 100))
  const savedAmount = centRound(Math.max(0, savedCents / 100))

  return {
    shows: n,
    days,
    tier,
    pricePerShow,
    standardTotal,
    transportFee,
    livingFee,
    livingWaived: waived,
    manualMisc,
    miscFee: centRound(miscCents / 100),
    discountAmount,
    discountedTotal,
    finalTotal,
    savedAmount,
    breakdown: [
      { label: '场次', value: `${n} 场（${days} 天）` },
      { label: '单场标准价', value: `¥${formatMoney(pricePerShow)}` },
      { label: '标准总价', value: `¥${formatMoney(standardTotal)}` },
      { label: '阶梯折扣', value: `${tier.discountText} (-¥${formatMoney(discountAmount)})` },
      {
        label: '运输费（按次·按约定填写）',
        value:
          agmTransport !== null
            ? `¥${formatMoney(transportFee)}（按约定）`
            : tier.miscFactor < 1
              ? `¥${formatMoney(transportFee)}（${tier.name}减免50%）`
              : `¥${formatMoney(TRANSPORT_FEE)} / 次`
      },
      {
        label: '生活费（按约定·承担方可选）',
        value: waived
          ? '甲方包干（不计入总金额）'
          : agmLiving !== null
            ? `¥${formatMoney(livingFee)}（按约定·剧团承担）`
            : tier.miscFactor < 1
              ? `¥${formatMoney(livingFee)}（¥${formatMoney(LIVING_FEE_PER_DAY)}×${days}天，减免50%）`
              : `¥${formatMoney(LIVING_FEE_PER_DAY)}×${days}天=¥${formatMoney(livingFeeStd)}`
      },
      { label: '最终合计', value: `¥${formatMoney(finalTotal)}`, highlight: true }
    ]
  }
}
