import Taro from '@tarojs/taro'
import { SMOKE_REPORT_KEY } from '../utils/smokeProbe'
import type { SmokeProgress, SmokeReport } from './types'

let lastReport: SmokeReport | null = null
let progress: SmokeProgress = { running: false, current: 0, total: 0, label: '待执行' }
const listeners = new Set<(p: SmokeProgress) => void>()

export function setLastReport(report: SmokeReport) {
  lastReport = report
  try {
    Taro.setStorageSync(SMOKE_REPORT_KEY, report)
  } catch {
    // ignore
  }
}

export function getLastReport(): SmokeReport | null {
  if (lastReport) return lastReport
  try {
    const raw = Taro.getStorageSync(SMOKE_REPORT_KEY) as SmokeReport | ''
    if (raw && typeof raw === 'object' && Array.isArray(raw.cases)) {
      lastReport = raw
      return raw
    }
  } catch {
    // ignore
  }
  return null
}

export function getProgress(): SmokeProgress {
  return progress
}

export function setProgress(next: SmokeProgress) {
  progress = next
  listeners.forEach((fn) => {
    try {
      fn(next)
    } catch {
      // ignore
    }
  })
}

export function subscribeProgress(fn: (p: SmokeProgress) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
