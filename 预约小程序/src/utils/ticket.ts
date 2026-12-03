import dayjs from 'dayjs'
import type { TicketEventType, TicketOrderStatus } from '../types/ticket'

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export const TYPE_META: Record<TicketEventType, { label: string; short: string; color: string; bg: string }> = {
  temple_fair: { label: '庙会演出', short: '庙会', color: '#8a5a12', bg: '#fbf1dc' },
  commercial: { label: '商业演出', short: '商演', color: '#1b4b7f', bg: '#e8f1f8' },
  public_welfare: { label: '公益性演出', short: '公益', color: '#1f6f4a', bg: '#e6f4ec' }
}

export function sessionTimeText(value?: string | null) {
  if (!value) return '待定'
  const d = dayjs(value)
  if (!d.isValid()) return '待定'
  return `${d.format('MM月DD日')} ${WEEK[d.day()]} ${d.format('HH:mm')}`
}

export function shortDateText(value?: string | null) {
  if (!value) return '待定'
  const d = dayjs(value)
  return d.isValid() ? d.format('MM月DD日 HH:mm') : '待定'
}

export function moneyText(value?: number | null) {
  if (value == null || Number.isNaN(Number(value))) return '—'
  return `¥${Number(value).toFixed(2).replace(/\.00$/, '')}`
}

export function priceRangeText(min?: number | null, max?: number | null, free?: boolean) {
  if (free) return '免费预约'
  if (min == null) return '价格待定'
  if (max != null && max > min) return `${moneyText(min)} 起`
  return moneyText(min)
}

export const ORDER_STATUS_TEXT: Record<TicketOrderStatus, string> = {
  pending_payment: '待支付',
  paid: '已支付',
  issued: '已出票',
  checked_in: '已核销',
  cancelled: '已取消',
  expired: '已超时',
  refunded: '已退款'
}

export function orderStatusText(status: TicketOrderStatus) {
  return ORDER_STATUS_TEXT[status] || status
}

/** 剩余支付时间（秒），已过期返回 0 */
export function secondsLeft(expireAt?: string | null, baseNow: number = Date.now()) {
  if (!expireAt) return 0
  const end = dayjs(expireAt).valueOf()
  if (!end) return 0
  return Math.max(0, Math.floor((end - baseNow) / 1000))
}

export function countdownText(seconds: number) {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}
