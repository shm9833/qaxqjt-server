import Taro from '@tarojs/taro'
import { ENABLE_MOCK_FALLBACK } from '../config/api'
import { plays as demoPlays } from '../data/plays'
import type {
  Booking,
  BookingStatus,
  CreateBookingInput,
  PageResult,
  Play,
  PlayCategory,
  PlayQuery,
  Session,
  UserProfile
} from '../types'
import { assetUrl, request } from './http'
import {
  groupPlayOptions,
  type PlayOption,
  type PlayOptionGroup,
  type PublicPlayCategory
} from '../utils/playGroups'
import { remainingOf } from '../utils/booking'

export type { PlayOption, PlayOptionGroup } from '../utils/playGroups'

// remainingOf 已抽到纯函数模块（无 Taro 依赖，便于单测），此处保持原有导出名不变
export { remainingOf }

/**
 * 数据服务层：对接 server/ 真实后端（/v1 公开接口）
 * - 剧目 / 场次 / 近期开演：GET /v1/plays/public、GET /v1/schedules/public
 * - 提交预约：POST /v1/appointments（匿名可提交，后台自动生成待确认预约 + draft 订单）
 * - 我的预约：GET /v1/appointments/public/mine 按手机号同步后台状态
 * - 取消预约：POST /v1/appointments/public/:no/cancel（后端作废预约并归还票池名额）
 */

const BOOKING_KEY = 'qaxqjt_bookings'
const PROFILE_KEY = 'qaxqjt_profile'
const TROUPE = '秦安县秦剧团文化演出有限公司'
/** 剧目+排期缓存有效期（毫秒）：实时事件到达即失效，短 TTL 仅作弱网兜底 */
const CATALOG_TTL = 3 * 1000

/** GET /v1/plays/public 返回的剧目字段 */
interface ApiPlay {
  id: string
  playCode?: string
  title: string
  subtitle?: string
  genre?: string
  durationMinutes?: number
  author?: string
  posterUrl?: string
  /** 剧照/轮播图 JSON（数组字符串 / {urls:[...]}），后端 Play.images 字段 */
  images?: string
  synopsis?: string
  castSummary?: string
}

/** GET /v1/schedules/public 返回的排期字段 */
interface ApiSchedule {
  id: string
  playId?: string
  playTitle?: string
  date: string
  dateEnd?: string
  week?: string
  time?: string
  venue?: string
  venueCity?: string
  venueDistrict?: string
  venueAddress?: string
  status?: string
  statusText?: string
  /** 线上票池上限；null/undefined = 未设票池（不限） */
  capacity?: number | null
  /** 已占用名额 */
  booked?: number
  /** 剩余可约名额；未设票池时为 null */
  remaining?: number | null
}

/** POST /v1/appointments 返回的预约主单（节选） */
interface ApiAppointment {
  id: string
  appointmentNo?: string
  status?: string
  preferredStartDate?: string
  createdAt?: string
  notice?: { title: string; message: string }
}

/** GET /v1/appointments/public/mine 返回的本人预约（节选） */
interface ApiPublicAppointment {
  appointmentNo?: string
  status?: string
  scheduleId?: string
  ticketCount?: number
}

function pad(n: number) {
  return n < 10 ? `0${n}` : `${n}`
}

function nowText() {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function today() {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 后端 genre（如「传统本戏」「折子戏」「现代戏」）→ 小程序分类 */
function mapCategory(genre?: string): PlayCategory {
  const text = genre || ''
  if (text.includes('折子')) return '折子戏'
  if (text.includes('现代')) return '现代戏'
  return '本戏'
}

/** 后端排期 → 小程序场次（capacity 为 null 表示剧团未设票池，视为不限） */
function toSession(row: ApiSchedule): Session {
  const capacity = row.capacity ?? row.remaining ?? null
  const booked = row.booked ?? 0
  const remaining = row.remaining != null
    ? row.remaining
    : capacity != null ? Math.max(capacity - booked, 0) : Infinity
  return {
    id: row.id,
    playId: row.playId || '',
    date: row.date,
    dateEnd: row.dateEnd && row.dateEnd !== row.date ? row.dateEnd : undefined,
    time: row.time || '待定',
    venue: row.venue || [row.venueDistrict, row.venueAddress].filter(Boolean).join(' · '),
    venueCity: row.venueCity || undefined,
    week: row.week || undefined,
    statusText: row.statusText || undefined,
    quota: capacity,
    booked,
    remaining,
    status: remaining <= 0 ? 'full' : 'onsale',
    capacityKnown: capacity != null
  }
}

/** 解析后端 Play.images（JSON 字符串）为绝对 URL 剧照数组；为空时回退封面，保证画廊总有内容 */
function parseStills(raw: string | undefined, fallback: string): string[] {
  const out: string[] = []
  if (raw) {
    let parsed: unknown = null
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = null
    }
    let list: unknown[] = []
    if (Array.isArray(parsed)) list = parsed
    else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { urls?: unknown[] }).urls)) {
      list = (parsed as { urls: unknown[] }).urls
    }
    list.forEach((item) => {
      const url = typeof item === 'string'
        ? item
        : item && typeof item === 'object' && typeof (item as { url?: unknown }).url === 'string'
          ? (item as { url: string }).url
          : ''
      if (url) out.push(assetUrl(url))
    })
  }
  if (out.length === 0 && fallback) out.push(fallback)
  return out
}

function toPlay(row: ApiPlay, sessions: Session[]): Play {
  const cover = assetUrl(row.posterUrl)
  const stills = parseStills(row.images, cover)
  const tags = [row.genre, row.durationMinutes ? `约 ${row.durationMinutes} 分钟` : ''].filter(
    (item): item is string => !!item
  )
  return {
    id: row.id,
    title: row.title,
    category: mapCategory(row.genre),
    cover,
    banner: cover,
    stills,
    tags,
    intro: row.synopsis || '暂无剧情简介',
    duration: row.durationMinutes || 0,
    troupe: TROUPE,
    venue: sessions[0]?.venue || '',
    price: 0,
    sessions
  }
}

let catalogCache: { at: number; list: Play[] } | null = null
/** 当前列表是否来自本地演示数据（后端不可达时的兜底） */
let usingMock = false

/** 剧目缓存失效：后台发布/排期变更时调用，保证事件后 1 秒内拉到新数据 */
export function invalidateCatalog(): void {
  catalogCache = null
}

/** 拉取剧目 + 排期并组装成页面需要的 Play 列表 */
async function fetchCatalog(): Promise<Play[]> {
  const now = Date.now()
  if (catalogCache && now - catalogCache.at < CATALOG_TTL) return catalogCache.list
  // 剧目是必需数据；排期失败时降级为空场次，避免整页“加载失败”
  const [playResult, scheduleResult] = await Promise.all([
    request<ApiPlay[]>('/plays/public', { query: { pageSize: 200 } })
      .then((rows) => ({ ok: true as const, rows }))
      .catch((err: Error) => ({ ok: false as const, err })),
    request<ApiSchedule[]>('/schedules/public')
      .then((rows) => ({ ok: true as const, rows }))
      .catch((err: Error) => ({ ok: false as const, err }))
  ])
  if (!playResult.ok) throw playResult.err
  const playRows = playResult.rows
  const scheduleRows = scheduleResult.ok ? scheduleResult.rows : []
  if (!scheduleResult.ok) {
    console.warn('[api] 排期接口不可用，先展示剧目列表：', scheduleResult.err.message)
  }
  const byPlayId = new Map<string, Session[]>()
  const byPlayTitle = new Map<string, Session[]>()
  scheduleRows.forEach((row) => {
    const session = toSession(row)
    if (row.playId) {
      const list = byPlayId.get(row.playId) || []
      list.push(session)
      byPlayId.set(row.playId, list)
    }
    if (row.playTitle) {
      const list = byPlayTitle.get(row.playTitle) || []
      list.push(session)
      byPlayTitle.set(row.playTitle, list)
    }
  })
  const list = playRows.map((row) =>
    toPlay(row, byPlayId.get(row.id) || byPlayTitle.get(row.title) || [])
  )
  // 排期缺失时不写缓存，下次进入页面会重新尝试补齐场次
  if (scheduleResult.ok) catalogCache = { at: now, list }
  return list
}

/** 读接口失败时按开关回退本地演示数据，保证离线预览可用 */
async function loadPlays(): Promise<Play[]> {
  try {
    const list = await fetchCatalog()
    usingMock = false
    return list
  } catch (err) {
    if (!ENABLE_MOCK_FALLBACK) throw err
    console.warn('[api] 后端剧目接口不可用，回退本地演示数据：', (err as Error).message)
    usingMock = true
    return demoPlays
  }
}

function readBookingList(): Booking[] {
  try {
    const raw = Taro.getStorageSync(BOOKING_KEY)
    return Array.isArray(raw) ? (raw as Booking[]) : []
  } catch {
    return []
  }
}

export function readBookings(): Booking[] {
  return readBookingList()
}

/** 本地预约变更订阅（预约 / 取消 / 后台状态同步后通知角标等 UI） */
type BookingListener = () => void
const bookingListeners = new Set<BookingListener>()

export function subscribeBookings(listener: BookingListener): () => void {
  bookingListeners.add(listener)
  return () => {
    bookingListeners.delete(listener)
  }
}

function writeBookings(list: Booking[]) {
  // 存储写失败不能影响已成功的预约结果（否则用户会看到「预约失败」并重复提交）
  try {
    Taro.setStorageSync(BOOKING_KEY, list)
  } catch (err) {
    console.warn('[api] 本地预约记录写入失败：', (err as Error).message)
    return
  }
  bookingListeners.forEach((listener) => listener())
}

/** 某场次剩余名额逻辑已迁至 utils/booking（纯函数），此处保持向后导出，见文件顶部。 */

/** 场次是否覆盖指定日期（多日连演在 dateEnd 之前都算有戏） */
function sessionCoversDate(session: Session, date: string): boolean {
  const end = session.dateEnd || session.date
  return session.date <= date && date <= end
}

export async function getPlays(query: PlayQuery = {}): Promise<PageResult<Play>> {
  const { category, keyword, date, page = 1, pageSize = 6 } = query
  const kw = (keyword || '').trim()
  let list = (await loadPlays()).slice()
  if (category && category !== '全部') {
    list = list.filter((p) => p.category === category)
  }
  if (date) {
    list = list.filter((p) => p.sessions.some((s) => s.status !== 'closed' && sessionCoversDate(s, date)))
  }
  if (kw) {
    list = list.filter(
      (p) => p.title.includes(kw) || p.tags.some((t) => t.includes(kw)) || p.intro.includes(kw)
    )
  }
  const start = (page - 1) * pageSize
  return {
    list: list.slice(start, start + pageSize),
    total: list.length,
    hasMore: start + pageSize < list.length
  }
}

export async function getPlayById(id: string): Promise<Play | undefined> {
  const list = await loadPlays()
  return list.find((p) => p.id === id)
}

/** 全量剧目（含档期），供「档期预约」页按日期聚合展示 */
export async function getAllPlays(): Promise<Play[]> {
  return (await loadPlays()).slice()
}

export interface UpcomingItem {
  play: Play
  session: Session
  remaining: number
}

/** 近期开演：按日期升序，取前 limit 场 */
export async function getUpcoming(limit = 3): Promise<UpcomingItem[]> {
  const base = today()
  const items: UpcomingItem[] = []
  const list = await loadPlays()
  list.forEach((play) => {
    play.sessions.forEach((session) => {
      if (session.status === 'closed') return
      if ((session.dateEnd || session.date) < base) return
      items.push({ play, session, remaining: remainingOf(session) })
    })
  })
  items.sort((a, b) => `${a.session.date}${a.session.time}`.localeCompare(`${b.session.date}${b.session.time}`))
  return items.slice(0, limit)
}

function mapBookingStatus(status?: string): BookingStatus {
  switch (status) {
    case 'confirmed':
      return 'confirmed'
    case 'completed':
    case 'done':
    case 'converted':
      return 'done'
    case 'cancelled':
    case 'canceled':
    case 'rejected':
      return 'canceled'
    default:
      return 'pending'
  }
}

const BOOKING_REQ_KEY = 'qaxqjt_booking_request'
const BOOKING_REQ_TTL = 120 * 1000

/**
 * 生成/复用预约幂等键：
 * 同一「场次 + 手机号 + 人数」在 2 分钟内重复提交（网络超时重试、连点）复用同一 requestId，
 * 后端据此返回首次预约结果，不重复建档、不重复占名额。
 */
function stableRequestId(scope: string): string {
  try {
    const raw = Taro.getStorageSync(BOOKING_REQ_KEY)
    const cached = raw ? (JSON.parse(String(raw)) as { scope: string; id: string; at: number }) : null
    if (cached && cached.scope === scope && cached.id && Date.now() - cached.at < BOOKING_REQ_TTL) {
      return cached.id
    }
  } catch {
    // 缓存损坏时直接重建
  }
  const id = `mb_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
  try {
    Taro.setStorageSync(BOOKING_REQ_KEY, JSON.stringify({ scope, id, at: Date.now() }))
  } catch {
    // 存储不可用时退化为单次键，仍然优于无幂等
  }
  return id
}

function clearRequestId(id: string) {
  try {
    const raw = Taro.getStorageSync(BOOKING_REQ_KEY)
    const cached = raw ? (JSON.parse(String(raw)) as { id?: string }) : null
    if (cached?.id === id) Taro.removeStorageSync(BOOKING_REQ_KEY)
  } catch {
    // ignore
  }
}

export async function createBooking(input: CreateBookingInput): Promise<Booking> {
  const play = await getPlayById(input.playId)
  if (!play) throw new Error('剧目不存在')
  if (usingMock) throw new Error('当前为离线演示数据，未连接剧团后台，暂不能提交预约')
  const session = play.sessions.find((s) => s.id === input.sessionId)
  if (!session) throw new Error('该场次暂不可预约')
  if (session.status === 'closed') throw new Error('该场次已停售')
  const duplicated = readBookingList().some(
    (b) => b.sessionId === session.id && (b.status === 'pending' || b.status === 'confirmed')
  )
  if (duplicated) throw new Error('您已预约该场次，请到「我的预约」查看')
  if (remainingOf(session) < input.count) throw new Error('余票不足，请减少人数或改选场次')

  const name = input.name.trim()
  const phone = input.phone.trim()
  const notes = [`预约场次：${session.date} ${session.time}`, `预约人数：${input.count} 人`]
  if (session.venue) notes.push(`演出场馆：${session.venue}`)
  if (input.remark) notes.push(`备注：${input.remark.trim()}`)

  const requestId = stableRequestId(`${session.id}:${phone}:${input.count}`)
  const appointment = await request<ApiAppointment>('/appointments', {
    method: 'POST',
    data: {
      requestId,
      customerName: name,
      phone,
      preferredStartDate: session.date,
      preferredEndDate: session.date,
      performanceCount: 1,
      scheduleId: session.id,
      ticketCount: input.count,
      packageType: 'custom',
      sourceChannel: 'miniapp',
      venueAddress: session.venue || undefined,
      specialRequirements: notes.join('；'),
      plays: [
        {
          playId: play.id,
          sortOrder: 1,
          performanceDate: session.date,
          performanceTime: session.time,
          note: `预约人数 ${input.count} 人`
        }
      ]
    }
  })
  clearRequestId(requestId)

  const booking: Booking = {
    id: appointment.appointmentNo || appointment.id,
    playId: play.id,
    playTitle: play.title,
    cover: play.cover,
    sessionId: session.id,
    date: session.date,
    time: session.time,
    venue: session.venue,
    name,
    phone,
    count: input.count,
    amount: play.price * input.count,
    status: mapBookingStatus(appointment.status),
    remark: input.remark?.trim() || undefined,
    createdAt: nowText(),
    notice: appointment.notice
  }
  writeBookings([booking, ...readBookingList()])
  saveProfile({ name, phone })
  catalogCache = null // 名额已占用，下次进列表重新拉票池
  return booking
}

/**
 * 意向剧目分组选项（预约登记表使用）：
 * - 分组顺序来自后台 /v1/play-categories/public 的 sortOrder，不在前端写死；
 * - 组内顺序保持 /v1/plays/public 返回顺序（后端按 createdAt desc 返回，新增剧目置顶）。
 */
export async function getPlayOptionGroups(): Promise<PlayOptionGroup[]> {
  const rows = await request<ApiPlay[]>('/plays/public', { query: { pageSize: 200 } })
  let categories: PublicPlayCategory[] = []
  try {
    const cats = await request<PublicPlayCategory[]>('/play-categories/public')
    categories = Array.isArray(cats) ? cats : []
  } catch {
    // 分类接口异常时仍展示剧目：按接口首次出现顺序分组，避免整块列表不可用
    categories = []
  }
  const plays = (Array.isArray(rows) ? rows : [])
    .filter((row) => row && row.id && row.title)
    .map((row) => ({ id: row.id, title: row.title, genre: row.genre }))
  return groupPlayOptions(plays, categories)
}

/** 演出预约登记表提交入参（对应网页 booking.html 完整表单） */
export interface AppointmentRegistrationInput {
  customerName: string
  phone: string
  organization?: string
  serviceType: string
  shows: number
  preferredStartDate: string
  venue: string
  selectedPlays: PlayOption[]
  remarks?: string
  transportFee?: number | null
  livingFee?: number | null
  livingWaived: boolean
  estimatedBudget: number
  agreed: boolean
}

export interface AppointmentRegistrationResult {
  appointmentNo: string
  status?: string
  /** 提交后即时反馈（后端下发：受理标题 + 30 分钟内电话回访） */
  notice?: { title: string; message: string }
}

/**
 * 提交演出预约登记表（POST /v1/appointments，与网页端同一接口与字段口径）
 * 服务类型、意向剧目、费用约定等网页端附属信息并入 specialRequirements，保证后台完整可见。
 */
export async function createAppointmentRegistration(
  input: AppointmentRegistrationInput
): Promise<AppointmentRegistrationResult> {
  const shows = Math.max(1, Math.min(180, Math.floor(Number(input.shows) || 1)))
  const customerName = input.customerName.trim()
  const phone = input.phone.trim()
  const organization = (input.organization || '').trim()
  const venue = input.venue.trim()
  const remarks = (input.remarks || '').trim()
  const plays = input.selectedPlays || []

  // 与网页端一致的档位包类型推断
  let packageType: 'temple_fair' | 'cultural_tourism' | 'campus_tour' | 'custom' = 'custom'
  if (shows >= 3) packageType = 'temple_fair'
  else if (/学校|校园|研学|小学|中学|大学|教育局/.test(input.serviceType + '|' + organization)) packageType = 'campus_tour'
  else if (/文旅|文化|旅游|景区|古镇|民俗村|非遗/.test(input.serviceType + '|' + organization)) packageType = 'cultural_tourism'

  // 地址粗切：省 / 市 / 区县（与网页端相同正则）
  let rest = venue
  let venueProvince = ''
  let venueCity = ''
  let venueDistrict = ''
  const pm = rest.match(/^([^省]*省)/)
  if (pm) {
    venueProvince = pm[1]
    rest = rest.slice(pm[0].length)
  }
  const cm = rest.match(/^([^市]*市)/)
  if (cm) {
    venueCity = cm[1]
    rest = rest.slice(cm[0].length)
  }
  const dm = rest.match(/^([^区县]*[区县])/)
  if (dm) venueDistrict = dm[1]

  const feeLine = `费用约定：运输费${
    input.transportFee !== null && input.transportFee !== undefined ? `¥${input.transportFee}` : '按档位标准'
  }；生活费${
    input.livingWaived
      ? '甲方包干（不计入总金额）'
      : input.livingFee !== null && input.livingFee !== undefined
        ? `¥${input.livingFee}`
        : '按档位标准'
  }`
  const specialRequirements = [
    remarks,
    `演出类型：${input.serviceType}`,
    plays.length ? `意向剧目：${plays.map((p) => `《${p.title}》`).join('、')}` : '',
    feeLine
  ]
    .filter(Boolean)
    .join('\n')

  const requestId = stableRequestId(`miniapp_booking_form:${phone}:${input.preferredStartDate}:${shows}`)
  const appointment = await request<ApiAppointment>('/appointments', {
    method: 'POST',
    data: {
      requestId,
      customerName,
      phone,
      organization,
      contactPerson: customerName,
      sourceChannel: 'miniapp_booking_form',
      preferredStartDate: input.preferredStartDate,
      preferredEndDate: '',
      performanceCount: shows,
      packageType,
      venueProvince,
      venueCity,
      venueDistrict,
      venueAddress: venue,
      estimatedBudget: Number(input.estimatedBudget) || 0,
      totalPerformanceFee: Number(input.estimatedBudget) || 0,
      specialRequirements,
      remarkInternal: `[source=miniapp_booking_form] agreeNotice=${input.agreed} transport=${
        input.transportFee === null || input.transportFee === undefined ? '' : input.transportFee
      } livingPayer=${input.livingWaived ? 'client' : 'troupe'} living=${
        input.livingWaived || input.livingFee === null || input.livingFee === undefined ? '' : input.livingFee
      }`,
      smsVerifiedFlag: false,
      plays: plays.map((play, index) => ({
        playId: play.id,
        sortOrder: index + 1,
        note: `《${play.title}》`
      }))
    }
  })
  clearRequestId(requestId)

  return {
    appointmentNo: appointment.appointmentNo || appointment.id,
    status: appointment.status,
    notice: appointment.notice
  }
}

/**
 * 用后台预约状态刷新本地记录（后台确认、驳回、转订单后自动同步）
 * 同时把本机缺失的远端预约回填到本地（换手机 / 清缓存后仍可查看与取消）
 * 网络不可用时静默保留本地数据，不阻塞「我的预约」展示
 */
/**
 * 预约状态同步结果（供「我的预约」做降级提示）
 * ok       —— 全部同步成功
 * offline  —— 接口不可用，展示本地缓存状态
 * partial  —— 接口可用，但有远端预约因场次下架无法还原展示信息
 */
export interface BookingSyncInfo {
  state: 'ok' | 'offline' | 'partial'
  unmatched: number
  syncedAt: number
}

let bookingSyncInfo: BookingSyncInfo = { state: 'ok', unmatched: 0, syncedAt: 0 }

export function getBookingSyncInfo(): BookingSyncInfo {
  return bookingSyncInfo
}

async function syncBookingStatus(): Promise<void> {
  const profile = getProfile()
  if (!profile?.phone) return
  let rows: ApiPublicAppointment[] = []
  try {
    const res = await request<{ list: ApiPublicAppointment[] }>('/appointments/public/mine', {
      query: { phone: profile.phone }
    })
    rows = res.list || []
  } catch {
    // 网络不可用：保留本地缓存照常展示，并标记为离线态供页面提示
    bookingSyncInfo = { state: 'offline', unmatched: 0, syncedAt: bookingSyncInfo.syncedAt }
    return
  }
  const remote = new Map<string, ApiPublicAppointment>()
  rows.forEach((row) => {
    if (row.appointmentNo) remote.set(row.appointmentNo, row)
  })
  if (!remote.size) {
    bookingSyncInfo = { state: 'ok', unmatched: 0, syncedAt: Date.now() }
    return
  }

  let changed = false
  const list = readBookingList().map((b) => {
    const status = remote.get(b.id)?.status
    const next = status ? mapBookingStatus(status) : b.status
    if (next === b.status) return b
    changed = true
    return { ...b, status: next }
  })

  // 本机没有的远端预约（换设备 / 清缓存）：按 scheduleId 回填剧目与场次信息
  const localIds = new Set(list.map((b) => b.id))
  const missing = rows.filter((row) => row.appointmentNo && !localIds.has(row.appointmentNo))
  let unmatched = 0
  if (missing.length) {
    const sessionIndex = await buildSessionIndex()
    missing.forEach((row) => {
      const hit = sessionIndex.get(String(row.scheduleId || ''))
      if (!hit) {
        // 场次已下架（历史预约）无法还原展示信息：不再静默丢弃，计入降级计数
        unmatched += 1
        return
      }
      list.push({
        id: row.appointmentNo as string,
        playId: hit.play.id,
        playTitle: hit.play.title,
        cover: hit.play.cover,
        sessionId: hit.session.id,
        date: hit.session.date,
        time: hit.session.time,
        venue: hit.session.venue,
        name: profile.name,
        phone: profile.phone,
        count: row.ticketCount || 1,
        amount: 0,
        status: mapBookingStatus(row.status),
        createdAt: nowText()
      })
      changed = true
    })
  }

  bookingSyncInfo = {
    state: unmatched > 0 ? 'partial' : 'ok',
    unmatched,
    syncedAt: Date.now()
  }
  if (changed) writeBookings(list)
}

/** 建立 scheduleId → 剧目/场次 索引（复用目录缓存，网络失败时返回空表） */
async function buildSessionIndex(): Promise<Map<string, { play: Play; session: Session }>> {
  if (!catalogCache) {
    try {
      await loadPlays()
    } catch {
      return new Map()
    }
  }
  const index = new Map<string, { play: Play; session: Session }>()
  catalogCache?.list.forEach((play) => {
    play.sessions.forEach((session) => index.set(session.id, { play, session }))
  })
  return index
}

export async function getBookings(status?: BookingStatus | 'all'): Promise<Booking[]> {
  await syncBookingStatus()
  const list = readBookingList()
  // 默认列表只展示有效预约与历史完成记录；已取消记录统一归入「已取消」标签
  const filtered = !status || status === 'all'
    ? list.filter((b) => b.status !== 'canceled')
    : list.filter((b) => b.status === status)
  // 兼容历史本地缓存：旧版本把封面存成了 api 域名绝对地址（被跨域策略拦截），这里统一改写
  return filtered
    .map((b) => ({ ...b, cover: assetUrl(b.cover) }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/**
 * 取消预约：调用后端匿名取消接口，后端作废预约并归还票池名额，
 * 成功后再更新本机状态，避免「本地已取消、后台仍占名额」。
 */
export async function cancelBooking(id: string): Promise<void> {
  const target = readBookingList().find((b) => b.id === id)
  if (!target) throw new Error('预约记录不存在')
  if (target.status !== 'pending' && target.status !== 'confirmed') {
    throw new Error('该预约当前状态不可取消')
  }
  const phone = target.phone || getProfile()?.phone
  // 没有手机号时不能只改本地状态，否则后台名额不会释放
  if (!phone) throw new Error('缺少手机号，无法取消，请联系剧团')
  try {
    await request(`/appointments/public/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      data: { phone }
    })
  } catch (err) {
    const msg = (err as Error).message || ''
    // 后台已作废/已转订单时，本地状态照常收敛；其余错误（手机号不匹配、断网）向上抛
    if (!/不可取消|不存在/.test(msg)) throw err
  }
  writeBookings(
    readBookingList().map((b) => (b.id === id ? { ...b, status: 'canceled' as BookingStatus } : b))
  )
  catalogCache = null // 名额已归还，下次进列表重新拉票池
}

export function getProfile(): UserProfile | null {
  try {
    const raw = Taro.getStorageSync(PROFILE_KEY)
    if (raw && raw.phone) return raw as UserProfile
    return null
  } catch {
    return null
  }
}

export function saveProfile(profile: UserProfile) {
  try {
    Taro.setStorageSync(PROFILE_KEY, profile)
  } catch (err) {
    console.warn('[api] 用户信息写入失败：', (err as Error).message)
  }
}

/** 我的页面统计 */
export function getStats() {
  const list = readBookingList()
  const active = list.filter((b) => b.status === 'pending' || b.status === 'confirmed')
  return {
    total: list.length,
    active: active.length,
    tickets: active.reduce((sum, b) => sum + b.count, 0)
  }
}
