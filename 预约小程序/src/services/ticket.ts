import Taro from '@tarojs/taro'
import { request } from './http'
import type {
  MyTicketOrder,
  SeatHoldResult,
  SeatMapData,
  TicketEventDetail,
  TicketEventSummary,
  TicketEventType,
  TicketOrderDetail,
  TicketSessionInfo,
  TicketVenueDetail
} from '../types/ticket'

/** 演出列表（type 为空表示全部） */
export function listTicketEvents(params: { type?: TicketEventType | ''; keyword?: string } = {}) {
  return request<TicketEventSummary[]>('/ticket/public/events', {
    query: { type: params.type || undefined, keyword: params.keyword || undefined }
  })
}

export function getTicketEvent(id: string) {
  return request<TicketEventDetail>(`/ticket/public/events/${id}`)
}

export function getTicketSession(id: string) {
  return request<TicketSessionInfo & { freeFlag: boolean; identityRequired: boolean }>(
    `/ticket/public/sessions/${id}`
  )
}

/** 座位图；version 传入后，若服务端版本未变化返回 changed=false */
export function getSeatMap(sessionId: string, version?: number) {
  return request<SeatMapData>(`/ticket/public/sessions/${sessionId}/seats`, {
    query: { version }
  })
}

export function holdSeats(sessionId: string, seatIds: string[]) {
  return request<SeatHoldResult>(`/ticket/public/sessions/${sessionId}/hold`, {
    method: 'POST',
    data: { seatIds }
  })
}

export interface CreateTicketOrderPayload {
  sessionId: string
  holdToken: string
  seatIds: string[]
  customerName: string
  phone: string
  idCard?: string
  openid?: string
  remark?: string
}

export function createTicketOrder(payload: CreateTicketOrderPayload) {
  return request<{
    order: { orderNo: string; status: string; payableAmount: number; expireAt: string; orderType: TicketEventType }
    tickets: Array<{ ticketNo: string; seatLabel: string; qrPayload: string }>
    free: boolean
  }>('/ticket/public/orders', { method: 'POST', data: payload })
}

export interface PayPrepareResult {
  mock: boolean
  /** 微信支付未开通时后端回退线下收款 */
  manual?: boolean
  payMode?: string
  orderNo: string
  amount: number
  /** 线下收款二维码（可为相对路径） */
  qrUrl?: string
  payee?: string
  /** 线下收款订单的保留截止时间 */
  expireAt?: string
  payParams?: {
    timeStamp: string
    nonceStr: string
    package: string
    signType: 'RSA'
    paySign: string
  }
}

export function prepareTicketPayment(orderNo: string, openid?: string) {
  return request<PayPrepareResult>(`/ticket/public/orders/${orderNo}/pay`, {
    method: 'POST',
    data: { openid }
  })
}

export function mockPayTicketOrder(orderNo: string) {
  return request<{
    orderNo: string
    status: string
    tickets: Array<{ ticketNo: string; seatLabel: string; qrPayload: string }>
  }>(`/ticket/public/orders/${orderNo}/mock-pay`, { method: 'POST', data: {} })
}

export function getTicketOrder(orderNo: string, phone?: string) {
  return request<TicketOrderDetail>(`/ticket/public/orders/${orderNo}`, { query: { phone } })
}

export function cancelTicketOrder(orderNo: string, phone?: string) {
  return request<{ orderNo: string; status: string }>(`/ticket/public/orders/${orderNo}/cancel`, {
    method: 'POST',
    data: { phone }
  })
}

/**
 * 我的票夹：必须已微信登录，服务端按微信身份（openid）判定归属。
 * phone 为可选筛选条件（例如同一微信代他人购票时按取票手机号过滤）。
 */
export async function listMyTicketOrders(phone?: string) {
  const session = await ensureWxLogin()
  if (!session) throw new Error('请先微信登录后查看票券')
  return request<MyTicketOrder[]>('/ticket/public/orders/mine', {
    query: { phone: phone || undefined }
  })
}

export function getTicketVenue(id: string) {
  return request<TicketVenueDetail>(`/ticket/public/venues/${id}`)
}

export interface WxUserProfile {
  id: string
  openid: string
  unionid?: string
  phone?: string
  nickname?: string
  avatarUrl?: string
  platform?: string
  lastLoginAt?: string | null
}

export interface WxLoginResult {
  token: string
  expiresIn: number
  user: WxUserProfile
}

/** wx.login 失败回调通常只给简短 errMsg，统一翻译成用户能据此行动的一句话 */
function explainLoginFail(errMsg: string): string {
  const msg = String(errMsg || '')
  if (/timeout|超时/i.test(msg)) return '微信登录超时，请检查网络后重试'
  if (/network|网络|net::/i.test(msg)) return '网络异常，请检查 Wi‑Fi 或移动数据后重试'
  if (/-1200|system error|permission denied/i.test(msg)) return '微信登录服务暂不可用，请稍后重试'
  if (/privacy|隐私/i.test(msg)) return '请先同意隐私保护指引后再登录'
  return '微信登录失败，请稍后重试'
}

/**
 * 取一次性登录 code。
 * 真机（尤其安卓）上优先调用宿主 wx.login，比经过框架代理更直接；
 * 宿主 API 不可用时回退 Taro.login，并统一加超时，避免按钮点击后无限等待无反馈。
 */
function requestLoginCode(timeoutMs = 10000): Promise<string> {
  // 本地联调：后端非生产环境接受 mock_ 前缀 code，免 AppID/AppSecret；固定 openid 避免重复建号
  if (process.env.NODE_ENV === 'development') {
    return Promise.resolve('mock_localdev')
  }
  return new Promise<string>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    function finish(code?: string, errMsg?: string) {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (code) resolve(code)
      else reject(new Error(explainLoginFail(errMsg || '')))
    }
    timer = setTimeout(() => finish(undefined, 'timeout'), timeoutMs)
    try {
      const wxApi = (globalThis as unknown as {
        wx?: { login?: (opts: { success?: (res: { code?: string }) => void; fail?: (err: { errMsg?: string }) => void }) => void }
      }).wx
      if (wxApi && typeof wxApi.login === 'function') {
        wxApi.login({
          success: (res) => finish(res?.code),
          fail: (err) => finish(undefined, err?.errMsg)
        })
        return
      }
    } catch {
      // 宿主 API 不可用：继续走 Taro.login 兜底
    }
    Taro.login()
      .then((res) => finish(res?.code))
      .catch((err) => finish(undefined, err?.errMsg || err?.message))
  })
}

/** 并发去重：wx.login 的 code 一次性有效，多个入口同时发起会互相顶掉 */
let loginPending: Promise<WxLoginResult> | null = null

/** 授权登录：取 code → 后端 code2Session → 落库并签发客户态 token */
export function wxLogin(extra: { nickname?: string; avatarUrl?: string } = {}): Promise<WxLoginResult> {
  if (loginPending) return loginPending
  loginPending = (async () => {
    const code = await requestLoginCode()
    const data = await request<WxLoginResult>('/ticket/public/wx-login', {
      method: 'POST',
      data: { code, ...extra }
    })
    if (!data || !data.token) throw new Error('微信登录未返回凭证，请稍后重试')
    Taro.setStorageSync('ticket_token', data.token)
    Taro.setStorageSync('ticket_openid', data.user?.openid || '')
    Taro.setStorageSync('ticket_user', JSON.stringify(data.user || {}))
    return data
  })()
  loginPending.then(
    () => {
      loginPending = null
    },
    () => {
      loginPending = null
    }
  )
  return loginPending
}

/** 已登录则复用本地会话，否则静默登录 */
export async function ensureWxLogin(): Promise<WxLoginResult | null> {
  const token = Taro.getStorageSync('ticket_token')
  if (token) {
    let user: WxUserProfile = { id: '', openid: Taro.getStorageSync('ticket_openid') || '' }
    try {
      user = JSON.parse(Taro.getStorageSync('ticket_user') || '{}') || user
    } catch {
      // 本地缓存损坏时忽略，仍可复用 token
    }
    return { token, expiresIn: 0, user }
  }
  try {
    return await wxLogin()
  } catch {
    return null
  }
}

/** 当前登录用户（校验 token 有效性，失效则抛错） */
export function getWxProfile() {
  return request<{ user: WxUserProfile }>('/ticket/public/wx-me')
}

/**
 * 绑定手机号
 * 优先 getPhoneNumber 一键授权（新版 code / 旧版 encryptedData+iv），
 * 用户拒绝时回退手动输入 phone（与下单手机号规则一致）。
 */
export function bindWxPhone(payload: {
  code?: string
  encryptedData?: string
  iv?: string
  phone?: string
}) {
  return request<WxLoginResult>('/ticket/public/wx-bind-phone', { method: 'POST', data: payload }).then(data => {
    if (data?.token) {
      Taro.setStorageSync('ticket_token', data.token)
      Taro.setStorageSync('ticket_user', JSON.stringify(data.user || {}))
    }
    return data
  })
}

/** 小程序登录换取 openid（支付必需；未配置时后端返回错误，前端自动降级） */
export async function getWxOpenid(): Promise<string> {
  const cached = Taro.getStorageSync('ticket_openid')
  const token = Taro.getStorageSync('ticket_token')
  if (cached && token) return cached
  const data = await wxLogin()
  return data?.user?.openid || ''
}
