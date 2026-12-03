/** 剧目分类 */
export type PlayCategory = '本戏' | '折子戏' | '现代戏'

/** 场次状态：可预约 / 已满 / 已停售 */
export type SessionStatus = 'onsale' | 'full' | 'closed'

/** 预约状态：待确认 / 已确认 / 已完成 / 已取消 */
export type BookingStatus = 'pending' | 'confirmed' | 'done' | 'canceled'

export interface Session {
  id: string
  playId: string
  /** 演出日期，格式 YYYY-MM-DD */
  date: string
  /** 连演结束日期，格式 YYYY-MM-DD；单日场次为空 */
  dateEnd?: string
  /** 开演时间，格式 HH:mm */
  time: string
  venue: string
  /** 场馆所在城市（如 天水市），后端 schedules/public 返回 */
  venueCity?: string
  /** 星期文案（如 星期日），后端返回 */
  week?: string
  /** 后端排期状态文案（如 已排期 / 已确认） */
  statusText?: string
  /** 总名额；null 表示剧团未设票池（不限） */
  quota: number | null
  /** 基础已约数（线上真实数据） */
  booked: number
  /** 剩余可约名额；未设票池时为 Infinity */
  remaining?: number
  status: SessionStatus
  /** 后端是否公布了票池；为 false 时展示「可预约」而不显示剩余数 */
  capacityKnown?: boolean
}

export interface Play {
  id: string
  title: string
  category: PlayCategory
  cover: string
  banner: string
  /** 剧照/轮播图（绝对 URL）；后端 Play.images 解析而来，为空时前端回退为封面 */
  stills: string[]
  tags: string[]
  intro: string
  /** 时长（分钟） */
  duration: number
  troupe: string
  venue: string
  /** 票价，0 表示公益免费 */
  price: number
  sessions: Session[]
}

export interface Booking {
  id: string
  playId: string
  playTitle: string
  cover: string
  sessionId: string
  date: string
  time: string
  venue: string
  name: string
  phone: string
  count: number
  amount: number
  status: BookingStatus
  remark?: string
  createdAt: string
  /** 提交后即时反馈（后端下发：业务进行中 + 30 分钟内电话回访） */
  notice?: { title: string; message: string }
}

export interface UserProfile {
  name: string
  phone: string
}

export interface PlayQuery {
  category?: string
  keyword?: string
  /** 仅保留该日期（YYYY-MM-DD）有场的剧目 */
  date?: string
  page?: number
  pageSize?: number
}

export interface PageResult<T> {
  list: T[]
  total: number
  hasMore: boolean
}

export interface CreateBookingInput {
  playId: string
  sessionId: string
  name: string
  phone: string
  count: number
  remark?: string
}
