export type CaseStatus = 'pending' | 'running' | 'passed' | 'failed' | 'skipped'

export interface SmokeCase {
  id: string
  name: string
  category: '接口' | '页面' | '交互' | '性能'
  status: CaseStatus
  durationMs: number
  expected: string
  actual: string
  error?: string
  /** 复现路径（路由 / 接口 / 选择器） */
  repro: string
}

export interface SmokeSummary {
  total: number
  passed: number
  failed: number
  skipped: number
  passRate: number
  accuracy: number
  apiSuccessRate: number
  durationMs: number
  within30s: boolean
}

export interface SmokeReport {
  runId: string
  startedAt: string
  finishedAt: string
  durationMs: number
  env: {
    apiBase: string
    sdkVersion: string
    platform: string
    taroEnv: string
  }
  cases: SmokeCase[]
  summary: SmokeSummary
}

export interface ProbeArm {
  runId: string
  route: string
  at: number
  delayMs: number
  selectors: string[]
}

export interface ProbeResult {
  runId: string
  route: string
  at: number
  elapsedMs: number
  settleMs: number
  counts: Record<string, number>
  ok: boolean
}

export interface SmokeProgress {
  running: boolean
  current: number
  total: number
  label: string
}
