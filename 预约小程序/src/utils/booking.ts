import type { Play, Session } from '../types'

/**
 * 预约可用性判定（纯函数，无 Taro 依赖，便于单元测试）
 * 预约开放状态完全由后端排期数据派生：
 *   - 场次未停售（status !== 'closed'）
 *   - 场次未开演（date + time 仍在未来）
 *   - 仍有余票（remainingOf > 0；未设票池视为充足）
 * 后端调整排期/票池后，schedule 域实时事件触发前端重拉，状态即时刷新。
 */

/** 某场次剩余名额；后端未公布票池时返回可约（无限） */
export function remainingOf(session: Session): number {
  if (session.status === 'closed') return 0
  if (!session.capacityKnown) return Number.MAX_SAFE_INTEGER
  if (session.remaining != null) return Math.max(session.remaining, 0)
  return Math.max((session.quota ?? 0) - session.booked, 0)
}

/** 解析 HH:mm，失败返回 null（如「夜场」「下午场」等非时刻文案） */
function parseTime(time?: string): { h: number; m: number } | null {
  if (!time) return null
  const m = /^\s*(\d{1,2}):(\d{2})/.exec(time)
  if (!m) return null
  const h = Number(m[1])
  const mm = Number(m[2])
  if (h < 0 || h > 23 || mm < 0 || mm > 59) return null
  return { h, m: mm }
}

/** 场次开演时刻的时间戳；time 非时刻时取当日 23:59:59（避免当天误判为已开演） */
export function sessionStartAt(session: Session): number {
  const [y, mo, d] = session.date.split('-').map(Number)
  const t = parseTime(session.time)
  const dt = new Date(y, (mo || 1) - 1, d || 1, t ? t.h : 23, t ? t.m : 59, t ? 0 : 59)
  return dt.getTime()
}

/** 场次是否已开演（含当天已过开演时刻） */
export function isSessionPast(session: Session, now: number = Date.now()): boolean {
  return sessionStartAt(session) <= now
}

/** 单场是否可预约：未停售 + 未开演 + 有余票 */
export function isSessionBookable(session: Session, now: number = Date.now()): boolean {
  if (session.status === 'closed') return false
  if (isSessionPast(session, now)) return false
  return remainingOf(session) > 0
}

/** 取第一个可预约场次（按原顺序） */
export function firstBookableSession(play: Play, now: number = Date.now()): Session | undefined {
  return play.sessions.find((s) => isSessionBookable(s, now))
}

export interface BookingGate {
  open: boolean
  /** 未开放时的友好提示原因（open=true 时为空串） */
  reason: string
}

/**
 * 剧目级预约开放判定 + 未开放原因
 * 优先级：无排期 > 全部已开演 > 全部停售 > 全部约满（停售/约满仅基于未开演场次判定）
 */
export function playBookingGate(play: Play, now: number = Date.now()): BookingGate {
  const sessions = play.sessions || []
  if (sessions.length === 0) {
    return { open: false, reason: '暂无排期，敬请期待' }
  }
  const anyBookable = sessions.some((s) => isSessionBookable(s, now))
  if (anyBookable) return { open: true, reason: '' }

  // 全部已开演 → 不展示未开放的细分原因
  if (sessions.every((s) => isSessionPast(s, now))) {
    return { open: false, reason: '近期场次均已开演，暂不可预约' }
  }
  // 仅基于「尚未开演」的场次判定停售 / 约满，避免已结束场次稀释原因
  const upcoming = sessions.filter((s) => !isSessionPast(s, now))
  if (upcoming.every((s) => s.status === 'closed')) {
    return { open: false, reason: '近期场次已停售，暂不可预约' }
  }
  if (upcoming.every((s) => remainingOf(s) <= 0)) {
    return { open: false, reason: '近期场次已约满，敬请期待加场' }
  }
  return { open: false, reason: '当前场次暂未开放预约，敬请期待' }
}

/** 座位状态摘要（用于排期卡片展示） */
export interface SeatSummary {
  known: boolean
  total: number
  booked: number
  remaining: number
  ratio: number // 已售占比 0~1
}

export function seatSummary(session: Session): SeatSummary {
  const known = !!session.capacityKnown
  const total = known && session.quota != null ? session.quota : 0
  const booked = session.booked || 0
  const remaining = remainingOf(session)
  const ratio = total > 0 ? Math.min(booked / total, 1) : 0
  return { known, total, booked, remaining, ratio }
}
