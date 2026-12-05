import Taro from '@tarojs/taro'
import { API_BASE_URL } from '../config/api'
import { getUpcoming } from '../services/api'
import { request } from '../services/http'
import {
  API_TIMEOUT_MS,
  PROBE_DELAY_MS,
  PROBE_TIMEOUT_MS,
  SMOKE_ARM_KEY,
  SMOKE_RESULT_PREFIX,
  TOTAL_BUDGET_MS
} from '../utils/smokeProbe'
import { setLastReport, setProgress } from './store'
import type { ProbeArm, ProbeResult, SmokeCase, SmokeReport } from './types'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function errorText(error: unknown): string {
  if (!error) return '未知错误'
  if (error instanceof Error) return error.message
  const anyError = error as { errMsg?: string; message?: string }
  return anyError.errMsg || anyError.message || String(error)
}

function withTimeout<T>(task: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    task.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

function localTime(ts = Date.now()): string {
  const d = new Date(ts)
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function progress(current: number, total: number, label: string) {
  setProgress({ running: true, current, total, label })
  try {
    Taro.showLoading({ title: `冒烟测试 ${current}/${total}`, mask: false })
  } catch {
    // ignore
  }
}

interface ApiSpec {
  id: string
  name: string
  expected: string
  repro: string
  run: () => Promise<string>
}

interface PageSpec {
  id: string
  name: string
  route: string
  url: string
  selectors: string[]
  maxMs: number
}

interface NavSpec {
  id: string
  name: string
  url: string
}

const API_SPECS: ApiSpec[] = [
  {
    id: 'api-plays',
    name: '剧目列表接口',
    expected: 'HTTP 成功且返回数组',
    repro: 'GET /v1/plays/public?pageSize=5',
    run: async () => {
      const rows = await withTimeout(
        request<unknown[]>('/plays/public', { query: { pageSize: 5 } }),
        API_TIMEOUT_MS,
        '剧目接口超时'
      )
      if (!Array.isArray(rows)) throw new Error('返回结构不是数组')
      if (rows.length > 0) {
        const first = rows[0] as { id?: string; title?: string }
        if (!first.id || !first.title) throw new Error('剧目缺少 id/title 字段')
      }
      return `数组长度 ${rows.length}`
    }
  },
  {
    id: 'api-schedules',
    name: '排期列表接口',
    expected: 'HTTP 成功且返回数组',
    repro: 'GET /v1/schedules/public',
    run: async () => {
      const rows = await withTimeout(
        request<unknown[]>('/schedules/public'),
        API_TIMEOUT_MS,
        '排期接口超时'
      )
      if (!Array.isArray(rows)) throw new Error('返回结构不是数组')
      if (rows.length > 0) {
        const first = rows[0] as { id?: string; date?: string }
        if (!first.id || !first.date) throw new Error('排期缺少 id/date 字段')
      }
      return `数组长度 ${rows.length}`
    }
  },
  {
    id: 'api-categories',
    name: '剧目分类接口',
    expected: 'HTTP 成功且返回数组',
    repro: 'GET /v1/play-categories/public',
    run: async () => {
      const rows = await withTimeout(
        request<unknown[]>('/play-categories/public'),
        API_TIMEOUT_MS,
        '分类接口超时'
      )
      if (!Array.isArray(rows)) throw new Error('返回结构不是数组')
      return `数组长度 ${rows.length}`
    }
  },
  {
    id: 'api-upcoming',
    name: '首页近期开演数据组装',
    expected: '返回数组，且元素包含 play/session',
    repro: 'getUpcoming(3) → /v1/plays/public + /v1/schedules/public',
    run: async () => {
      const list = await withTimeout(getUpcoming(3), API_TIMEOUT_MS, '近期开演数据超时')
      if (!Array.isArray(list)) throw new Error('返回结构不是数组')
      if (list.length > 0 && (!list[0].play || !list[0].session)) {
        throw new Error('数据项缺少 play/session')
      }
      return `近期场次 ${list.length} 条`
    }
  }
]

const PAGE_SPECS: PageSpec[] = [
  {
    id: 'page-home',
    name: '首页加载与关键元素渲染',
    route: 'pages/home/index',
    url: '/pages/home/index',
    selectors: ['#smoke-home-root', '#smoke-home-hero', '#smoke-home-quick', '#smoke-home-upcoming-item|#smoke-home-upcoming-empty'],
    maxMs: 3000
  },
  {
    id: 'page-plays',
    name: '演出列表页跳转与渲染',
    route: 'pages/plays/index',
    url: '/pages/plays/index',
    selectors: ['#smoke-plays-root', '#smoke-plays-summary', '#smoke-plays-item'],
    maxMs: 3000
  },
  {
    id: 'page-orders',
    name: '预约页跳转与渲染',
    route: 'pages/orders/index',
    url: '/pages/orders/index',
    selectors: ['#smoke-orders-root', '#smoke-orders-tabs'],
    maxMs: 3000
  },
  {
    id: 'page-mine',
    name: '我的页跳转与渲染',
    route: 'pages/mine/index',
    url: '/pages/mine/index',
    selectors: ['#smoke-mine-root', '#smoke-mine-stats'],
    maxMs: 3000
  }
]

const NAV_SPECS: NavSpec[] = [
  { id: 'nav-schedules', name: '核心入口 · 档期预约', url: '/pages/schedules/index' },
  { id: 'nav-booking', name: '核心入口 · 预约登记', url: '/pages/booking/index' }
]

async function waitProbe(runId: string, timeoutMs: number): Promise<ProbeResult | null> {
  const key = SMOKE_RESULT_PREFIX + runId
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const result = Taro.getStorageSync(key) as ProbeResult | ''
      if (result && typeof result === 'object' && result.runId === runId) {
        Taro.removeStorageSync(key)
        return result
      }
    } catch {
      // ignore
    }
    await sleep(100)
  }
  return null
}

function makeCase(
  id: string,
  name: string,
  category: SmokeCase['category'],
  status: SmokeCase['status'],
  durationMs: number,
  expected: string,
  actual: string,
  repro: string,
  error?: string
): SmokeCase {
  return { id, name, category, status, durationMs, expected, actual, error, repro }
}

function buildSummary(cases: SmokeCase[], durationMs: number) {
  const total = cases.length
  const passed = cases.filter((c) => c.status === 'passed').length
  const failed = cases.filter((c) => c.status === 'failed').length
  const skipped = cases.filter((c) => c.status === 'skipped').length
  const effective = total - skipped
  const rate = effective > 0 ? passed / effective : 1
  const apiCases = cases.filter((c) => c.category === '接口' && c.id !== 'api-rate')
  const apiPassed = apiCases.filter((c) => c.status === 'passed').length
  return {
    total,
    passed,
    failed,
    skipped,
    passRate: Math.round(rate * 1000) / 10,
    accuracy: Math.round(rate * 1000) / 10,
    apiSuccessRate: apiCases.length ? Math.round((apiPassed / apiCases.length) * 1000) / 10 : 0,
    durationMs,
    within30s: durationMs <= TOTAL_BUDGET_MS
  }
}

function buildReport(cases: SmokeCase[], startedAt: number): SmokeReport {
  const durationMs = Date.now() - startedAt
  let sdkVersion = 'unknown'
  let platform = 'unknown'
  try {
    const sys = Taro.getSystemInfoSync()
    sdkVersion = sys.SDKVersion || 'unknown'
    platform = sys.platform || 'unknown'
  } catch {
    // ignore
  }
  return {
    runId: `smoke_${startedAt}`,
    startedAt: localTime(startedAt),
    finishedAt: localTime(),
    durationMs,
    env: {
      apiBase: API_BASE_URL,
      sdkVersion,
      platform,
      taroEnv: process.env.TARO_ENV || 'weapp'
    },
    cases,
    summary: buildSummary(cases, durationMs)
  }
}

/**
 * 执行全量核心链路冒烟测试。
 * 注意：Tab 页切换会关闭当前冒烟页，但本函数运行在模块作用域，仍会继续执行；
 * 结束后通过 reLaunch 回到冒烟页展示报告。
 */
export async function runSmoke(): Promise<SmokeReport> {
  const startedAt = Date.now()
  const runId = `smoke_${startedAt}`
  const cases: SmokeCase[] = []
  const totalSteps = API_SPECS.length + 1 + PAGE_SPECS.length + NAV_SPECS.length + 2
  let step = 0

  try {
    // 1) 接口用例（并行）
    progress(++step, totalSteps, '接口连通性')
    const apiResults = await Promise.all(
      API_SPECS.map(async (spec) => {
        const t0 = Date.now()
        try {
          const actual = await spec.run()
          return makeCase(spec.id, spec.name, '接口', 'passed', Date.now() - t0, spec.expected, actual, spec.repro)
        } catch (error) {
          return makeCase(
            spec.id,
            spec.name,
            '接口',
            'failed',
            Date.now() - t0,
            spec.expected,
            '请求失败',
            spec.repro,
            errorText(error)
          )
        }
      })
    )
    cases.push(...apiResults)

    const apiPassed = apiResults.filter((c) => c.status === 'passed').length
    const apiRate = apiResults.length ? apiPassed / apiResults.length : 0
    cases.push(
      makeCase(
        'api-rate',
        '接口请求成功率',
        '接口',
        apiRate >= 0.9 ? 'passed' : 'failed',
        0,
        '接口成功率 ≥ 90%',
        `成功率 ${(apiRate * 100).toFixed(1)}%（${apiPassed}/${apiResults.length}）`,
        '并行请求 /v1/plays/public、/v1/schedules/public、/v1/play-categories/public、getUpcoming(3)',
        apiRate >= 0.9 ? undefined : '接口成功率低于阈值'
      )
    )

    // 2) 页面加载 + 关键元素渲染
    for (const spec of PAGE_SPECS) {
      progress(++step, totalSteps, spec.name)
      const t0 = Date.now()
      const arm: ProbeArm = {
        runId,
        route: spec.route,
        at: t0,
        delayMs: PROBE_DELAY_MS,
        selectors: spec.selectors
      }
      try {
        Taro.setStorageSync(SMOKE_ARM_KEY, arm)
      } catch {
        // ignore
      }

      try {
        await withTimeout(Taro.switchTab({ url: spec.url }), 3000, '页面切换超时')
      } catch (error) {
        try {
          Taro.removeStorageSync(SMOKE_ARM_KEY)
        } catch {
          // ignore
        }
        cases.push(
          makeCase(
            spec.id,
            spec.name,
            '页面',
            'failed',
            Date.now() - t0,
            `页面可打开且元素存在，加载 ≤ ${spec.maxMs}ms`,
            '页面切换失败',
            `Taro.switchTab({ url: '${spec.url}' })`,
            errorText(error)
          )
        )
        continue
      }

      const probe = await waitProbe(runId, PROBE_TIMEOUT_MS)
      const loadMs = probe ? Math.max(0, probe.elapsedMs - probe.settleMs) : -1
      const ok = !!probe && probe.ok && loadMs <= spec.maxMs
      const countOf = (group: string) =>
        group.split('|').reduce((sum, sel) => sum + (probe ? probe.counts[sel] || 0 : 0), 0)
      const actual = probe
        ? `加载 ${loadMs}ms，元素 ${spec.selectors.map((s) => `${s}:${countOf(s)}`).join('，')}`
        : '未收到页面探针结果'
      cases.push(
        makeCase(
          spec.id,
          spec.name,
          '页面',
          ok ? 'passed' : 'failed',
          Date.now() - t0,
          `页面可打开且元素存在，加载 ≤ ${spec.maxMs}ms`,
          actual,
          `Taro.switchTab({ url: '${spec.url}' }) → 探针 ${spec.selectors.join(', ')}`,
          ok
            ? undefined
            : !probe
              ? '页面探针未回传（页面未接入或渲染超时）'
              : !probe.ok
                ? `关键元素缺失：${spec.selectors.filter((s) => countOf(s) === 0).join(', ')}`
                : `页面加载 ${loadMs}ms 超过阈值 ${spec.maxMs}ms`
        )
      )
    }

    // 3) 核心入口跳转
    for (const spec of NAV_SPECS) {
      progress(++step, totalSteps, spec.name)
      const t0 = Date.now()
      try {
        await withTimeout(Taro.navigateTo({ url: spec.url }), 3000, '入口跳转超时')
        const cost = Date.now() - t0
        await sleep(150)
        try {
          await Taro.navigateBack()
        } catch {
          // ignore
        }
        cases.push(
          makeCase(
            spec.id,
            spec.name,
            '交互',
            cost <= 3000 ? 'passed' : 'failed',
            cost,
            '跳转成功且响应 ≤ 3000ms',
            `跳转耗时 ${cost}ms`,
            `Taro.navigateTo({ url: '${spec.url}' })`,
            cost <= 3000 ? undefined : '入口响应超过 3000ms'
          )
        )
      } catch (error) {
        cases.push(
          makeCase(
            spec.id,
            spec.name,
            '交互',
            'failed',
            Date.now() - t0,
            '跳转成功且响应 ≤ 3000ms',
            '跳转失败',
            `Taro.navigateTo({ url: '${spec.url}' })`,
            errorText(error)
          )
        )
      }
    }

    // 4) Tab 切换（用户基础操作响应）
    progress(++step, totalSteps, '底部 Tab 切换响应')
    {
      const t0 = Date.now()
      try {
        await withTimeout(Taro.switchTab({ url: '/pages/home/index' }), 3000, 'Tab 切换超时')
        const cost = Date.now() - t0
        cases.push(
          makeCase(
            'op-tab',
            '底部 Tab 切换响应',
            '交互',
            cost <= 1500 ? 'passed' : 'failed',
            cost,
            'Tab 切换成功且响应 ≤ 1500ms',
            `切换耗时 ${cost}ms`,
            "Taro.switchTab({ url: '/pages/home/index' })",
            cost <= 1500 ? undefined : 'Tab 响应超过 1500ms'
          )
        )
      } catch (error) {
        cases.push(
          makeCase(
            'op-tab',
            '底部 Tab 切换响应',
            '交互',
            'failed',
            Date.now() - t0,
            'Tab 切换成功且响应 ≤ 1500ms',
            '切换失败',
            "Taro.switchTab({ url: '/pages/home/index' })",
            errorText(error)
          )
        )
      }
    }

    // 5) 全量耗时（30 秒预算）
    progress(++step, totalSteps, '汇总报告')
    {
      const cost = Date.now() - startedAt
      cases.push(
        makeCase(
          'perf-total',
          '全量链路耗时',
          '性能',
          cost <= TOTAL_BUDGET_MS ? 'passed' : 'failed',
          cost,
          `全量执行 ≤ ${TOTAL_BUDGET_MS}ms`,
          `实际 ${cost}ms`,
          '一次完整冒烟测试的总耗时',
          cost <= TOTAL_BUDGET_MS ? undefined : '总耗时超过 30 秒'
        )
      )
    }
  } finally {
    try {
      Taro.hideLoading()
    } catch {
      // ignore
    }
  }

  const report = buildReport(cases, startedAt)
  setLastReport(report)
  setProgress({
    running: false,
    current: cases.length,
    total: cases.length,
    label: report.summary.failed ? '测试完成（存在失败）' : '测试完成（全部通过）'
  })
  try {
    await Taro.reLaunch({ url: '/smoke/pages/index/index?done=1' })
  } catch {
    // ignore
  }
  return report
}
