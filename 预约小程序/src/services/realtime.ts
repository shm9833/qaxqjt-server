import Taro from '@tarojs/taro'
import { API_BASE_URL, API_PREFIX } from '../config/api'

/**
 * 三端实时同步客户端（小程序）
 * - 优先 WebSocket：wss://api.qaxqjt.cn/ws，服务端只推版本号
 * - 兜底轮询：每秒拉一次 /v1/realtime/version（前台运行时）
 * - 收到版本变化后由业务层失效缓存并重新拉取，保证 1 秒内呈现最新数据
 */

export type RealtimeDomain =
  | 'config'
  | 'catalog'
  | 'content'
  | 'schedule'
  | 'seat'
  | 'ticket'
  | 'booking'
  | 'message'
export type RealtimeStatus = 'connecting' | 'open' | 'closed'

type ChangeListener = (domain: RealtimeDomain, version: number) => void
type StatusListener = (status: RealtimeStatus) => void

const DOMAINS: RealtimeDomain[] = [
  'config',
  'catalog',
  'content',
  'schedule',
  'seat',
  'ticket',
  'booking',
  'message'
]
const POLL_INTERVAL = 1000
const HEARTBEAT_INTERVAL = 25000
const MAX_BACKOFF = 30000

let versions: Record<string, number> = {}
let status: RealtimeStatus = 'closed'
let started = false
let visible = true
let socket: any = null
let retries = 0
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let polling = false
let versionPrimed = false

const changeListeners = new Set<ChangeListener>()
const statusListeners = new Set<StatusListener>()

function log(...args: unknown[]) {
  console.info('[realtime]', ...args)
}

function wsUrl(): string {
  // H5 本地联调时 API_BASE_URL 为空（走 devServer 代理），WS 需回落到同源
  if (!API_BASE_URL && typeof window !== 'undefined' && window.location) {
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws'
    return `${protocol}://${window.location.host}/ws`
  }
  return `${API_BASE_URL.replace(/^http/, 'ws')}/ws`
}

function setStatus(next: RealtimeStatus) {
  if (status === next) return
  status = next
  statusListeners.forEach((fn) => fn(next))
}

function maxVersion(): number {
  return Object.values(versions).reduce((max, value) => (value > max ? value : max), 0)
}

/** 合并服务端版本，按域派发变化；首个快照只做基线，不派发（页面挂载时已自行拉取最新数据） */
function applyVersions(next: Record<string, number> | undefined) {
  if (!next) return
  const primed = versionPrimed
  const changed: Array<[RealtimeDomain, number]> = []
  DOMAINS.forEach((domain) => {
    const value = Number(next[domain] || 0)
    if (!Number.isFinite(value)) return
    if (value > (versions[domain] || 0)) {
      versions[domain] = value
      if (primed) changed.push([domain, value])
    }
  })
  versionPrimed = true
  changed.forEach(([domain, version]) => {
    log('domain changed', domain, version)
    changeListeners.forEach((fn) => {
      try {
        fn(domain, version)
      } catch (err) {
        console.warn('[realtime] listener error', err)
      }
    })
  })
}

export function onRealtimeChange(listener: ChangeListener): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

export function onRealtimeStatus(listener: StatusListener): () => void {
  statusListeners.add(listener)
  return () => statusListeners.delete(listener)
}

export function getRealtimeStatus(): RealtimeStatus {
  return status
}

export function getRealtimeVersions(): Record<string, number> {
  return { ...versions }
}

function clearTimers() {
  if (reconnectTimer) clearTimeout(reconnectTimer)
  if (pollTimer) clearInterval(pollTimer)
  if (heartbeatTimer) clearInterval(heartbeatTimer)
  reconnectTimer = null
  pollTimer = null
  heartbeatTimer = null
}

function closeSocket() {
  if (!socket) return
  try {
    socket.close({ code: 1000 })
  } catch (_) {
    // 忽略重复关闭
  }
  socket = null
}

function scheduleReconnect() {
  if (!started || !visible) return
  const delay = Math.min(MAX_BACKOFF, 1000 * Math.pow(2, retries))
  retries += 1
  reconnectTimer = setTimeout(connect, delay)
}

function bindSocket(task: any) {
  socket = task
  task.onOpen(() => {
    retries = 0
    setStatus('open')
    log('websocket open')
    try {
      task.send({ data: JSON.stringify({ type: 'sync' }) })
    } catch (_) {
      // 忽略握手消息失败
    }
    if (heartbeatTimer) clearInterval(heartbeatTimer)
    heartbeatTimer = setInterval(() => {
      try {
        task.send({ data: JSON.stringify({ type: 'ping' }) })
      } catch (_) {
        // 忽略心跳发送失败
      }
    }, HEARTBEAT_INTERVAL)
  })

  task.onMessage((res: { data: string }) => {
    let msg: any = null
    try {
      msg = JSON.parse(res.data)
    } catch (_) {
      return
    }
    if (!msg) return
    if (msg.type === 'hello' || msg.type === 'sync') {
      applyVersions(msg.domains)
    } else if (msg.type === 'change') {
      applyVersions({ [msg.domain]: msg.version })
    }
  })

  task.onError((err: { errMsg?: string }) => {
    log('websocket error', err?.errMsg || '')
  })

  task.onClose(() => {
    log('websocket closed')
    socket = null
    if (heartbeatTimer) clearInterval(heartbeatTimer)
    heartbeatTimer = null
    setStatus('closed')
    scheduleReconnect()
  })
}

function connect() {
  if (!started || !visible) return
  if (socket) return
  setStatus('connecting')
  try {
    const maybe: any = Taro.connectSocket({ url: wsUrl() })
    if (maybe && typeof maybe.then === 'function') {
      maybe.then((task: any) => bindSocket(task)).catch(() => {
        setStatus('closed')
        scheduleReconnect()
      })
    } else {
      bindSocket(maybe)
    }
  } catch (err) {
    log('connect failed', err)
    setStatus('closed')
    scheduleReconnect()
  }
}

/** 轮询版本接口：仅在版本前进时派发变化 */
async function pollOnce() {
  if (polling || !started || !visible) return
  polling = true
  try {
    const res = await Taro.request({
      url: `${API_BASE_URL}${API_PREFIX}/realtime/version?since=${maxVersion()}`,
      method: 'GET',
      timeout: 5000,
      header: { 'Cache-Control': 'no-cache' }
    })
    const body: any = res.data
    if (body && body.ok && body.data) {
      applyVersions(body.data.domains)
    }
  } catch (_) {
    // 网络异常静默，下一轮继续
  } finally {
    polling = false
  }
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = setInterval(pollOnce, POLL_INTERVAL)
  void pollOnce()
}

/** 启动实时同步（App 启动时调用一次） */
export function startRealtime() {
  if (started) return
  started = true
  visible = true
  connect()
  startPolling()
  log('started')
}

/** 前台恢复：立即校准一次并重连 */
export function resumeRealtime() {
  visible = true
  if (!started) {
    startRealtime()
    return
  }
  if (!socket) connect()
  if (!pollTimer) startPolling()
  void pollOnce()
}

/** 退到后台：暂停轮询与连接，避免无意义请求 */
export function pauseRealtime() {
  visible = false
  clearTimers()
  closeSocket()
  setStatus('closed')
}

export function stopRealtime() {
  started = false
  visible = false
  clearTimers()
  closeSocket()
  setStatus('closed')
}
