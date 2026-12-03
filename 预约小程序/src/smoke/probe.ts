import Taro, { useDidShow } from '@tarojs/taro'
import { PROBE_DELAY_MS, PROBE_TIMEOUT_MS, SMOKE_ARM_KEY, SMOKE_RESULT_PREFIX } from './constants'
import type { ProbeArm, ProbeResult } from './types'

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
