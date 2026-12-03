import Taro from '@tarojs/taro'

/** 消息分类展示元信息（列表标签、详情页统一复用） */
export const MESSAGE_CATEGORY_META: Record<string, { label: string; color: string; bg: string }> = {
  appointment: { label: '预约', color: '#1b4b7f', bg: 'rgba(27, 75, 127, 0.08)' },
  order: { label: '订单', color: '#b26a00', bg: 'rgba(178, 106, 0, 0.10)' },
  refund: { label: '退款', color: '#b3261e', bg: 'rgba(179, 38, 30, 0.08)' },
  system: { label: '系统', color: '#2e7d32', bg: 'rgba(46, 125, 50, 0.08)' }
}

/** 消息分类中文名；未知分类统一显示「通知」 */
export function messageCategoryLabel(category?: string): string {
  return MESSAGE_CATEGORY_META[category || '']?.label || '通知'
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : `${n}`
}

/** 兼容 "2026-11-28T10:00:00.000Z" / "2026-11-28 10:00:00" / 秒级、毫秒级时间戳 */
function parseTime(input: string): Date | null {
  const text = input.trim()
  if (!text) return null
  if (/^\d{10,13}$/.test(text)) {
    return new Date(text.length === 10 ? Number(`${text}000`) : Number(text))
  }
  // 带时区（Z / +08:00）的时间交给原生解析，避免本地时区换算错误
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) {
    const zoned = new Date(text)
    if (!Number.isNaN(zoned.getTime())) return zoned
  }
  const match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/)
  if (!match) {
    const fallback = new Date(text)
    return Number.isNaN(fallback.getTime()) ? null : fallback
  }
  return new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4] || 0),
    Number(match[5] || 0),
    Number(match[6] || 0)
  )
}

/** 消息时间：今天显示 HH:mm，其余显示 MM-DD */
export function formatMessageTime(input?: string): string {
  if (!input) return ''
  const date = parseTime(input)
  if (!date) return input.slice(0, 16)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) return `${pad(date.getHours())}:${pad(date.getMinutes())}`
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 详情页时间：完整到分钟，如 2026-11-28 10:00 */
export function formatMessageDateTime(input?: string): string {
  if (!input) return ''
  const date = parseTime(input)
  if (!date) return input
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`
}

/** payload 常见字段的中文标签；未登记的键名原样展示 */
const PAYLOAD_LABELS: Record<string, string> = {
  orderNo: '订单号',
  appointmentNo: '预约单号',
  ticketNo: '票号',
  playTitle: '剧目',
  sessionDate: '演出日期',
  sessionTime: '开演时间',
  amount: '金额',
  refundAmount: '退款金额',
  venue: '场馆',
  remark: '备注'
}

export interface PayloadEntry {
  key: string
  label: string
  value: string
}

/** 把消息 payload（对象或 JSON 字符串）拍平成可展示的键值对列表 */
export function payloadEntries(payload: unknown): PayloadEntry[] {
  let data: unknown = payload
  if (typeof payload === 'string') {
    const text = payload.trim()
    if (!text) return []
    try {
      data = JSON.parse(text)
    } catch {
      return []
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  return Object.entries(data as Record<string, unknown>)
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([key, value]) => ({
      key,
      label: PAYLOAD_LABELS[key] || key,
      value: typeof value === 'object' ? JSON.stringify(value) : String(value)
    }))
}

/** tabBar 页面只能 switchTab 打开（会丢弃 query），普通页面走 navigateTo */
const TAB_PAGES = ['pages/home/index', 'pages/plays/index', 'pages/orders/index', 'pages/mine/index']

/** 按消息携带的 pagePath 跳转，兼容不带前导斜杠、带查询串、指向 tabBar 页等情况 */
export function openMessagePagePath(pagePath: string): void {
  const trimmed = (pagePath || '').trim()
  if (!trimmed) return
  const url = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  const base = url.split('?')[0]
  if (TAB_PAGES.includes(base.replace(/^\//, ''))) {
    Taro.switchTab({ url: base }).catch(() => undefined)
    return
  }
  Taro.navigateTo({ url }).catch(() => {
    Taro.switchTab({ url: base }).catch(() => undefined)
  })
}
