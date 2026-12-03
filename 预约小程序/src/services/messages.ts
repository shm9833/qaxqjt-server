import { request } from './http'

/**
 * 消息中心服务层（契约由后端同事实现，前端按约定对接）
 * - GET  /v1/messages?category=&page=&pageSize=&since=
 * - GET  /v1/messages/unread
 * - POST /v1/messages/:id/read
 * - POST /v1/messages/read-all
 * 失败统一抛 ApiError（由 services/http 的 request 产生），此处不吞错。
 */

export interface MessageItem {
  id: string
  /** booking / order / refund / system */
  category: string
  type?: string
  title: string
  body: string
  /** 业务字段，后端可能是对象或 JSON 字符串 */
  payload?: Record<string, unknown> | string | null
  /** 点击消息后要跳转的小程序页面路径，可为空 */
  pagePath?: string | null
  /** 已读时间；为空表示未读 */
  readAt?: string | null
  createdAt: string
}

export interface MessageMeta {
  total: number
  page: number
  pageSize: number
  unread: number
}

export interface MessagePage {
  items: MessageItem[]
  meta: MessageMeta
}

export interface MessageUnread {
  total: number
  byCategory: Record<string, number>
}

export interface MessageListQuery {
  category?: string
  page?: number
  pageSize?: number
  since?: string
}

const DEFAULT_PAGE_SIZE = 20

function pickRecord(raw: unknown): Record<string, any> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, any>) : {}
}

function toMessageItem(raw: unknown): MessageItem | null {
  const row = pickRecord(raw)
  if (row.id === undefined || row.id === null || row.id === '') return null
  const pagePath = row.pagePath ?? row.page_path ?? null
  const readAt = row.readAt ?? row.read_at ?? null
  const createdAt = row.createdAt ?? row.created_at ?? ''
  return {
    id: String(row.id),
    category: row.category ? String(row.category) : 'system',
    type: row.type ? String(row.type) : undefined,
    title: row.title ? String(row.title) : '通知',
    body: row.body ? String(row.body) : '',
    payload: row.payload ?? null,
    pagePath: pagePath ? String(pagePath) : null,
    readAt: readAt ? String(readAt) : null,
    createdAt: createdAt ? String(createdAt) : ''
  }
}

function toPage(raw: unknown): MessagePage {
  const obj = pickRecord(raw)
  const rawItems = Array.isArray(raw) ? raw : Array.isArray(obj.items) ? obj.items : []
  const items = rawItems
    .map(toMessageItem)
    .filter((item): item is MessageItem => item !== null)
  const meta = pickRecord(obj.meta)
  return {
    items,
    meta: {
      total: Number(meta.total) || items.length,
      page: Number(meta.page) || 1,
      pageSize: Number(meta.pageSize) || DEFAULT_PAGE_SIZE,
      unread: Number(meta.unread) || 0
    }
  }
}

/** meta.unread 存在时才同步全局未读数，避免字段缺失时把角标清零 */
function syncUnreadFromMeta(raw: unknown) {
  const meta = pickRecord(pickRecord(raw).meta)
  if (meta.unread === undefined || meta.unread === null || meta.unread === '') return
  setUnreadTotal(Number(meta.unread) || 0)
}

/** 拉取消息列表（category 为空表示全部） */
export async function listMessages(query: MessageListQuery = {}): Promise<MessagePage> {
  const { category, page = 1, pageSize = DEFAULT_PAGE_SIZE, since } = query
  const raw = await request<unknown>('/messages', {
    query: { category, page, pageSize, since }
  })
  syncUnreadFromMeta(raw)
  return toPage(raw)
}

/** 未读汇总：总数 + 各分类未读数 */
export async function getUnread(): Promise<MessageUnread> {
  const raw = await request<unknown>('/messages/unread')
  const obj = pickRecord(raw)
  const byCategoryRaw = pickRecord(obj.byCategory)
  const byCategory: Record<string, number> = {}
  Object.keys(byCategoryRaw).forEach((key) => {
    byCategory[key] = Number(byCategoryRaw[key]) || 0
  })
  const total = Number(obj.total) || 0
  setUnreadTotal(total)
  return { total, byCategory }
}

const readIds = new Set<string>()

/** 标记单条消息已读 */
export async function markRead(id: string): Promise<void> {
  if (!id) return
  await request<unknown>(`/messages/${encodeURIComponent(id)}/read`, { method: 'POST' })
  // 同一条消息重复标记时不再重复扣减本地未读数
  if (!readIds.has(id)) {
    readIds.add(id)
    setUnreadTotal(unreadTotal - 1)
  }
}

/** 全部标记已读，返回后端实际更新的条数 */
export async function markAllRead(): Promise<{ updated: number }> {
  const raw = await request<unknown>('/messages/read-all', { method: 'POST' })
  const updated = Number(pickRecord(raw).updated)
  setUnreadTotal(0)
  return { updated: Number.isFinite(updated) ? updated : 0 }
}

/* ------------------------- 未读数全局共享（入口角标 / tabBar 红点） ------------------------- */

let unreadTotal = 0
const unreadListeners = new Set<(total: number) => void>()

export function getUnreadTotal(): number {
  return unreadTotal
}

export function setUnreadTotal(total: number): void {
  const next = Math.max(0, Math.floor(Number(total) || 0))
  if (next === unreadTotal) return
  unreadTotal = next
  unreadListeners.forEach((listener) => {
    try {
      listener(next)
    } catch (err) {
      console.warn('[messages] unread listener error', err)
    }
  })
}

export function subscribeUnread(listener: (total: number) => void): () => void {
  unreadListeners.add(listener)
  return () => {
    unreadListeners.delete(listener)
  }
}

/* ------------------------- 列表 → 详情 的轻量数据传递 ------------------------- */

const messageCache = new Map<string, MessageItem>()

export function cacheMessage(item?: MessageItem | null): void {
  if (!item || !item.id) return
  messageCache.set(item.id, item)
}

export function getCachedMessage(id: string): MessageItem | undefined {
  return id ? messageCache.get(id) : undefined
}
