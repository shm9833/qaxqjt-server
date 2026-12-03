import Taro from '@tarojs/taro'

/** 升级链路日志前缀：真机调试、线上日志均可按此检索 */
const LOG_PREFIX = '[version-update]'
/** 点击升级后，等待微信下载安装包并回调 onUpdateReady 的最长时间 */
export const CHECK_TIMEOUT = 20000
/** applyUpdate 正常会立即重启；超过该时长页面仍存活则视为未生效，需兜底指引 */
export const APPLY_FALLBACK_DELAY = 1500

/** applyUpdate 的结果：只有 applied 才表示已交给微信执行重启 */
export type UpdateApplyResult = 'applied' | 'not-ready' | 'unsupported' | 'failed'

/** 主动检查更新的结果，用于区分「没有新版本 / 下载失败 / 超时 / 环境不支持」 */
export type UpdateCheckResult = 'ready' | 'no-update' | 'timeout' | 'failed' | 'unsupported'

let manager: any = null
let managerSource = ''
/** 微信是否已完成新版本下载（onUpdateReady 已回调） */
let ready = false
/** 最近一次原生检测是否发现新版本（用于区分下载失败与无新版本） */
let lastCheckHadUpdate = false
/** 微信是否已回调过 onCheckForUpdate（用于区分「尚未检测」与「已检测无更新」） */
let checkCompleted = false
/** 版本弹窗是否展示中：用于避免与系统更新弹窗重复提示 */
let dialogVisible = false
let waiters: Array<(ready: boolean) => void> = []
let readyListeners: Array<() => void> = []

/** 统一日志埋点：console 便于真机调试，reportEvent 上报微信自定义分析，实时日志进入运维中心 */
export function logUpdateEvent(name: string, detail: Record<string, unknown> = {}): void {
  try {
    console.info(`${LOG_PREFIX} ${name}`, detail)
  } catch {
    // 日志本身异常不影响业务流程
  }
  try {
    const payload: Record<string, string> = { event: name }
    Object.keys(detail).forEach(key => {
      payload[key] = String(detail[key])
    })
    ;(Taro as any).reportEvent?.('qaxqjt_version_update', payload)
  } catch {
    // 埋点失败静默忽略
  }
  try {
    const logger = resolveRealtimeLogger()
    if (logger) {
      let text = ''
      try {
        text = JSON.stringify(detail)
      } catch {
        text = ''
      }
      logger.info(`${LOG_PREFIX} ${name} ${text}`)
    }
  } catch {
    // 实时日志不可用（低版本基础库/未开通）时静默忽略
  }
}

let realtimeLogger: any = null
let realtimeLoggerResolved = false

/**
 * 获取微信实时日志管理器（wx.getRealtimeLogManager，基础库 2.7.1+）。
 * 仅在正式版/体验版上传到微信后台后，日志才会出现在公众平台「运维中心」。
 */
function resolveRealtimeLogger(): any {
  if (realtimeLoggerResolved) return realtimeLogger
  realtimeLoggerResolved = true
  try {
    const wxApi = (globalThis as any)?.wx
    if (wxApi && typeof wxApi.getRealtimeLogManager === 'function') {
      realtimeLogger = wxApi.getRealtimeLogManager()
    }
  } catch {
    realtimeLogger = null
  }
  if (!realtimeLogger) {
    try {
      const api = (Taro as any).getRealtimeLogManager
      if (typeof api === 'function') realtimeLogger = api.call(Taro)
    } catch {
      realtimeLogger = null
    }
  }
  try {
    realtimeLogger?.setFilterMsg?.('version-update')
  } catch {
    // 过滤标签仅用于后台检索，失败不影响写入
  }
  return realtimeLogger
}

/** 当前运行环境（release/trial/develop），用于把「无法自动升级」解释清楚 */
export function getMiniProgramEnv(): { envVersion: string; version: string; sdkVersion: string } {
  let envVersion = ''
  let version = ''
  let sdkVersion = ''
  try {
    const info = (Taro.getAccountInfoSync?.() as any)?.miniProgram || {}
    envVersion = String(info.envVersion || '')
    version = String(info.version || '')
  } catch {
    // 非微信环境
  }
  try {
    sdkVersion = String((Taro.getSystemInfoSync?.() as any)?.SDKVersion || '')
  } catch {
    // 忽略
  }
  return { envVersion: envVersion || 'unknown', version: version || 'unknown', sdkVersion: sdkVersion || 'unknown' }
}

/**
 * 获取原生更新管理器。
 * 优先使用宿主 wx.getUpdateManager（不依赖 Taro 版本是否代理该 API），失败再回退 Taro。
 * 获取失败不写死初始化标记，后续点击升级仍可重试。
 */
function resolveUpdateManager(): { manager: any; source: string } {
  try {
    const wxApi = (globalThis as any)?.wx
    if (wxApi && typeof wxApi.getUpdateManager === 'function') {
      return { manager: wxApi.getUpdateManager(), source: 'wx' }
    }
  } catch (err) {
    logUpdateEvent('manager_wx_error', { message: String(err) })
  }
  try {
    const taroApi = (Taro as any).getUpdateManager
    if (typeof taroApi === 'function') {
      return { manager: taroApi.call(Taro), source: 'taro' }
    }
  } catch (err) {
    logUpdateEvent('manager_taro_error', { message: String(err) })
  }
  return { manager: null, source: '' }
}

function settleWaiters(value: boolean): void {
  const list = waiters
  waiters = []
  list.forEach(fn => {
    try {
      fn(value)
    } catch {
      // 单个等待者异常不影响其他回调
    }
  })
}

/**
 * 自动升级仅在正式版可用：
 * 开发者工具（develop）与体验版（trial）不会下发安装包，调用检测只会空等到超时。
 */
function isAutoUpdateSupportedEnv(): boolean {
  const { envVersion } = getMiniProgramEnv()
  return envVersion !== 'develop' && envVersion !== 'trial'
}

/**
 * 初始化微信原生更新管理器（仅 weapp）。
 * 原生 onUpdateReady 只在安装包真正下载完成后触发，applyUpdate 在此之前调用是无效的。
 */
export function setupUpdateManager(): any {
  if (manager) return manager
  if (process.env.TARO_ENV !== 'weapp') {
    logUpdateEvent('skip_non_weapp', { env: process.env.TARO_ENV })
    return null
  }
  const resolved = resolveUpdateManager()
  manager = resolved.manager
  managerSource = resolved.source
  if (!manager) {
    logUpdateEvent('manager_unavailable', getMiniProgramEnv())
    return null
  }
  logUpdateEvent('manager_ready', { source: managerSource, ...getMiniProgramEnv() })
  try {
    manager.onCheckForUpdate?.((res: { hasUpdate?: boolean }) => {
      const hasUpdate = !!res?.hasUpdate
      lastCheckHadUpdate = hasUpdate
      checkCompleted = true
      logUpdateEvent('check_result', { hasUpdate })
      if (!hasUpdate) settleWaiters(false)
    })
    manager.onUpdateReady?.(() => {
      ready = true
      logUpdateEvent('update_ready')
      settleWaiters(true)
      readyListeners.forEach(cb => {
        try {
          cb()
        } catch (err) {
          logUpdateEvent('ready_listener_error', { message: String(err) })
        }
      })
    })
    manager.onUpdateFailed?.((err?: { errMsg?: string }) => {
      ready = false
      logUpdateEvent('update_failed', { message: String(err?.errMsg || '') })
      settleWaiters(false)
    })
  } catch (err) {
    logUpdateEvent('manager_bind_error', { message: String(err) })
  }
  return manager
}

/** 新版本安装包是否已下载完成（此时 applyUpdate 才会生效） */
export function isUpdateReady(): boolean {
  return ready
}

/** 订阅「安装包已就绪」事件，返回取消订阅函数 */
export function subscribeUpdateReady(cb: () => void): () => void {
  readyListeners.push(cb)
  return () => {
    readyListeners = readyListeners.filter(fn => fn !== cb)
  }
}

export function setVersionDialogVisible(visible: boolean): void {
  dialogVisible = visible
}

export function isVersionDialogVisible(): boolean {
  return dialogVisible
}

/** 启动/回前台时静默触发一次原生检测（不等待结果，避免产生超时日志） */
export function triggerCheck(): void {
  setupUpdateManager()
  if (!manager) return
  // 微信在启动/回前台时会自动检查更新；原生 UpdateManager 没有 checkForUpdate 方法，不可主动调用
  logUpdateEvent('check_triggered', { source: managerSource, checkCompleted, hadUpdate: lastCheckHadUpdate })
}

/**
 * 用户点击升级时主动检测，并等待安装包就绪。
 * 微信在 checkForUpdate 发现新版本后会后台下载，下载完成触发 onUpdateReady。
 */
export function checkForUpdate(): Promise<UpdateCheckResult> {
  if (!isAutoUpdateSupportedEnv()) {
    logUpdateEvent('env_unsupported', getMiniProgramEnv())
    return Promise.resolve('unsupported')
  }
  setupUpdateManager()
  if (!manager) return Promise.resolve('unsupported')
  if (ready) return Promise.resolve('ready')
  if (checkCompleted && !lastCheckHadUpdate) {
    logUpdateEvent('check_skip_no_update')
    return Promise.resolve('no-update')
  }
  return new Promise<UpdateCheckResult>(resolve => {
    let settled = false
    const waiter = (ok: boolean) => {
      if (ok) {
        finish('ready')
      } else {
        // 原生回调失败：若检测阶段发现过新版本，则属于下载/安装失败；否则是确实没有新版本
        finish(lastCheckHadUpdate ? 'failed' : 'no-update')
      }
    }
    const finish = (result: UpdateCheckResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // 超时/失败后移除等待者，避免多次点击后 waiters 数组持续增长
      waiters = waiters.filter(fn => fn !== waiter)
      resolve(result)
    }
    const timer = setTimeout(() => {
      logUpdateEvent('check_timeout', { timeout: CHECK_TIMEOUT })
      finish('timeout')
    }, CHECK_TIMEOUT)
    waiters.push(waiter)
    // 仅等待微信自动回调（onCheckForUpdate / onUpdateReady / onUpdateFailed），不可主动调用 checkForUpdate
    logUpdateEvent('check_start', { source: managerSource, checkCompleted, hadUpdate: lastCheckHadUpdate, ready })
  })
}

/** 调用微信 applyUpdate；未就绪时直接返回 not-ready，避免无反馈的静默调用 */
export function applyUpdate(): UpdateApplyResult {
  setupUpdateManager()
  if (!manager) return 'unsupported'
  if (!ready) {
    logUpdateEvent('apply_skipped', { reason: 'not-ready' })
    return 'not-ready'
  }
  try {
    manager.applyUpdate()
    logUpdateEvent('apply_called')
    return 'applied'
  } catch (err) {
    logUpdateEvent('apply_error', { message: String(err) })
    return 'failed'
  }
}

/** 退出小程序：用户下次进入时微信会加载已下载的新版本。返回是否成功调用 */
export function exitForUpdate(): boolean {
  const api = (Taro as any).exitMiniProgram
  if (typeof api !== 'function') {
    logUpdateEvent('exit_unsupported')
    return false
  }
  try {
    logUpdateEvent('exit_mini_program')
    api.call(Taro, {})
    return true
  } catch (err) {
    logUpdateEvent('exit_error', { message: String(err) })
    return false
  }
}
