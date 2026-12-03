const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function parseDate(date: string): Date {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1)
}

function pad(n: number) {
  return n < 10 ? `0${n}` : `${n}`
}

/** 2026-11-15 -> 11月15日 周日 */
export function formatDateCN(date: string): string {
  const d = parseDate(date)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEK[d.getDay()]}`
}

/** 2026-11-15 -> 11月15日 */
export function formatMonthDay(date: string): string {
  const d = parseDate(date)
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

/** 连演区间：11月15日-17日 / 11月15日-12月2日；单日时退化为 formatMonthDay */
export function dateRangeText(start: string, end?: string): string {
  if (!end || end === start) return formatMonthDay(start)
  const s = parseDate(start)
  const e = parseDate(end)
  if (s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth()) {
    return `${s.getMonth() + 1}月${s.getDate()}日-${e.getDate()}日`
  }
  return `${formatMonthDay(start)}-${formatMonthDay(end)}`
}

/** 今天 / 明天 / 后天 / 11月20日 */
export function relativeDay(date: string): string {
  const target = parseDate(date)
  const now = new Date()
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const diff = Math.round((target.getTime() - base.getTime()) / 86400000)
  if (diff === 0) return '今天'
  if (diff === 1) return '明天'
  if (diff === 2) return '后天'
  return formatMonthDay(date)
}

/** 0 -> 免费，50 -> ¥50 */
export function priceText(price: number): string {
  return price > 0 ? `¥${price}` : '免费'
}

export function amountText(amount: number): string {
  return amount > 0 ? `¥${amount}` : '免费'
}

/** 演出时间一行文案：11月15日 周日 19:30 */
export function showTimeText(date: string, time: string): string {
  return `${formatDateCN(date)} ${time}`
}

/** 手机号脱敏：138****1234 */
export function maskPhone(phone: string): string {
  if (!phone || phone.length !== 11) return phone
  return `${phone.slice(0, 3)}****${phone.slice(7)}`
}

/** 身份证脱敏：6205**********12 */
export function maskIdCard(idCard: string): string {
  if (!idCard || idCard.length < 8) return idCard
  return `${idCard.slice(0, 4)}${'*'.repeat(Math.max(6, idCard.length - 6))}${idCard.slice(-2)}`
}

/** 取票码/票号脱敏：仅保留末 4 位 */
export function maskCode(code: string): string {
  if (!code || code.length <= 4) return code
  return `${'*'.repeat(code.length - 4)}${code.slice(-4)}`
}

export function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
