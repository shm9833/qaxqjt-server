import Taro, { useDidShow } from '@tarojs/taro'
import type { ProbeArm, ProbeResult } from '../smoke/types'

/** 冒烟测试使用的本地存储键（带命名空间，避免污染业务数据） */
export const SMOKE_ARM_KEY = 'qaxqjt_smoke_arm'
export const SMOKE_RESULT_PREFIX = 'qaxqjt_smoke_probe_'
export const SMOKE_REPORT_KEY = 'qaxqjt_smoke_last_report'

/** 页面探针默认等待数据渲染的时间 */
export const PROBE_DELAY_MS = 1200
/** 单个页面等待探针回传的上限 */
export const PROBE_TIMEOUT_MS = 6000
/** 单个接口校验上限 */
export const API_TIMEOUT_MS = 8000
/** 全量链路目标耗时 */
export const TOTAL_BUDGET_MS = 30000

function readArm(): ProbeArm | null {
  try {
    const arm = Taro.getStorageSync(SMOKE_ARM_KEY) as ProbeArm | ''
    if (!arm || typeof arm !== 'object' || !arm.route || !arm.runId) return null
    return arm
  } catch {
    return null
  }
}

function finishProbe(arm: ProbeArm, counts: Record<string, number>) {
  const result: ProbeResult = {
    runId: arm.runId,
    route: arm.route,
    at: Date.now(),
    elapsedMs: Date.now() - arm.at,
    settleMs: arm.delayMs,
    counts,
    ok: arm.selectors.every((sel) => (counts[sel] || 0) > 0)
  }
  try {
    Taro.setStorageSync(SMOKE_RESULT_PREFIX + arm.runId, result)
  } catch {
    // 存储失败时由 runner 超时兜底
  }
  try {
    Taro.removeStorageSync(SMOKE_ARM_KEY)
  } catch {
    // ignore
  }
  try {
    Taro.eventCenter.trigger('smoke:probe', result)
  } catch {
    // ignore
  }
}

/**
 * 页面探针：冒烟测试切换到本页后，统计关键元素渲染数量并回传。
 * 未处于测试状态时零开销（仅一次同步 storage 读取）。
 */
export function runPageProbe(route: string, selectors: string[]) {
  const arm = readArm()
  if (!arm || arm.route !== route) return
  if (Date.now() - arm.at > PROBE_TIMEOUT_MS * 2) return

  const delay = arm.delayMs || PROBE_DELAY_MS
  setTimeout(() => {
    try {
      const query = Taro.createSelectorQuery()
      selectors.forEach((sel) => query.selectAll(sel).boundingClientRect())
      query.exec((res) => {
        const counts: Record<string, number> = {}
        selectors.forEach((sel, index) => {
          const rects = res && res[index]
          counts[sel] = Array.isArray(rects) ? rects.length : 0
        })
        finishProbe(arm, counts)
      })
    } catch {
      finishProbe(arm, {})
    }
  }, delay)
}

/** 页面接入探针的 hook（需在组件顶层调用） */
export function useSmokeProbe(route: string, selectors: string[]) {
  useDidShow(() => {
    runPageProbe(route, selectors)
  })
}
