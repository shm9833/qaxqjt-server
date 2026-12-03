/**
 * 微信开发者工具复跑脚本
 *
 * 前置条件：
 * 1. 已安装微信开发者工具，并已登录有该小程序权限的账号；
 * 2. 开发者工具「设置 → 安全设置」已开启「服务端口」；
 * 3. 已构建小程序：在 预约小程序 目录执行 npm run build:weapp；
 * 4. 已安装依赖：在本目录执行 npm install。
 *
 * 使用：
 *   node run.js
 *   npm test
 *
 * 可选环境变量：
 *   WX_DEVTOOLS_CLI   开发者工具 cli.bat 路径（默认自动探测常见安装路径）
 *   WX_PROJECT_PATH   小程序项目路径（默认 ../../预约小程序）
 *   SMOKE_TIMEOUT_MS  等待报告超时，默认 60000
 *   SMOKE_KEEP_OPEN   设为 1 时执行完不关闭开发者工具
 */

const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

const PROJECT_PATH = process.env.WX_PROJECT_PATH || path.resolve(__dirname, '../../预约小程序')
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 60000)
const REPORT_KEY = 'qaxqjt_smoke_last_report'
const SMOKE_PAGE = '/smoke/pages/index/index?autorun=1'

const CLI_CANDIDATES = [
  process.env.WX_DEVTOOLS_CLI,
  'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat',
  'C:/Program Files/Tencent/微信web开发者工具/cli.bat',
  'C:/Program Files (x86)/Tencent/微信开发者工具/cli.bat',
  'C:/Program Files/Tencent/微信开发者工具/cli.bat'
].filter(Boolean)

function findCli() {
  for (const cli of CLI_CANDIDATES) {
    try {
      if (fs.existsSync(cli)) return cli
    } catch (e) {
      // ignore
    }
  }
  return null
}

function fail(message) {
  console.error('[smoke-weapp] ' + message)
  process.exit(2)
}

function normalizeReport(value) {
  if (!value) return null
  const report = value && value.data && value.data.cases ? value.data : value
  if (!report || !Array.isArray(report.cases) || !report.summary) return null
  return report
}

async function readReport(miniProgram) {
  try {
    const value = await miniProgram.callWxMethod('getStorageSync', REPORT_KEY)
    return normalizeReport(value)
  } catch (e) {
    return null
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Node 新版 spawn 不能直接执行 .bat，改为通过 cmd.exe 启动 cli auto，
 * 再连接 automator 的 WebSocket 端口。
 */
async function connectByCli(automator, cliPath, port, timeoutMs) {
  const quote = (s) => `'${String(s).replace(/'/g, "''")}'`
  const command = `& ${quote(cliPath)} auto --project ${quote(PROJECT_PATH)} --auto-port ${port}`
  console.log('[smoke-weapp] launching:', command)
  // 通过 PowerShell 调用 .bat：避免 Node 直接 spawn .bat 的 ENOENT，并正确处理含空格/中文的路径
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', command], {
    stdio: 'ignore',
    windowsHide: true
  })

  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const miniProgram = await automator.connect({ wsEndpoint: `ws://127.0.0.1:${port}` })
      return { miniProgram, child }
    } catch (e) {
      await sleep(1000)
    }
  }
  child.kill()
  throw new Error(
    '无法连接开发者工具自动化端口 ws://127.0.0.1:' +
      port +
      '，请确认已登录开发者工具、已开启服务端口，或调整 WX_AUTO_PORT'
  )
}

async function main() {
  if (!fs.existsSync(path.join(PROJECT_PATH, 'project.config.json'))) {
    fail('未找到小程序项目：' + PROJECT_PATH + '（可用 WX_PROJECT_PATH 指定）')
  }
  const distApp = path.join(PROJECT_PATH, 'dist', 'app.json')
  if (!fs.existsSync(distApp)) {
    fail('未找到 dist/app.json，请先在 预约小程序 目录执行 npm run build:weapp')
  }
  const appJson = fs.readFileSync(distApp, 'utf8')
  if (!/smoke/.test(appJson)) {
    fail('dist/app.json 中未发现 smoke 分包，请确认已构建最新代码')
  }

  let automator
  try {
    automator = require('miniprogram-automator')
  } catch (e) {
    fail('缺少 miniprogram-automator，请在本目录执行 npm install')
  }

  const cliPath = findCli()
  if (!cliPath) {
    fail('未找到微信开发者工具 cli.bat，请设置 WX_DEVTOOLS_CLI 环境变量')
  }

  console.log('[smoke-weapp] project =', PROJECT_PATH)
  console.log('[smoke-weapp] cli     =', cliPath)

  const port = Number(process.env.WX_AUTO_PORT || 9420)
  const { miniProgram, child } = await connectByCli(automator, cliPath, port, 60000)
  const logs = []
  try {
    miniProgram.on('console', (msg) => {
      if (logs.length < 100) logs.push(String((msg && msg.args) || msg).slice(0, 300))
    })
    miniProgram.on('exception', (err) => {
      if (logs.length < 100) logs.push('exception: ' + JSON.stringify(err).slice(0, 300))
    })
  } catch (e) {
    // 低版本 automator 可能不支持事件
  }

  try {
    await sleep(3000)
    const before = await readReport(miniProgram)
    const baselineRunId = before ? before.runId : ''

    let page = null
    let lastError = null
    for (let i = 0; i < 3; i++) {
      try {
        page = await miniProgram.reLaunch(SMOKE_PAGE)
        break
      } catch (e) {
        lastError = e
        await sleep(2000)
      }
    }
    if (!page) throw lastError || new Error('打开冒烟测试页面失败')
    console.log('[smoke-weapp] opened', page && page.path)

    // 兜底：若未自动开始，3 秒后尝试点击按钮
    setTimeout(async () => {
      try {
        const current = await miniProgram.currentPage()
        const btn = await current.$('#smoke-run-btn')
        if (btn) await btn.tap()
      } catch (e) {
        // ignore
      }
    }, 3000)

    const started = Date.now()
    let report = null
    while (Date.now() - started < TIMEOUT_MS) {
      await new Promise((resolve) => setTimeout(resolve, 700))
      const current = await readReport(miniProgram)
      if (current && current.runId && current.runId !== baselineRunId && current.summary) {
        report = current
        break
      }
    }

    if (!report) {
      const shot = path.join(__dirname, 'timeout-' + Date.now() + '.png')
      try {
        await miniProgram.screenshot({ path: shot })
      } catch (e) {
        // ignore
      }
      throw new Error('等待测试报告超时（' + TIMEOUT_MS + 'ms），截图：' + shot)
    }

    const out = path.join(__dirname, 'report-' + report.runId + '.json')
    const latest = path.join(__dirname, 'report-latest.json')
    const payload = { report, logs, capturedAt: new Date().toISOString() }
    fs.writeFileSync(out, JSON.stringify(payload, null, 2), 'utf8')
    fs.writeFileSync(latest, JSON.stringify(payload, null, 2), 'utf8')

    const s = report.summary
    console.log('[smoke-weapp] report =', out)
    console.log(
      '[smoke-weapp] summary = total:%d passed:%d failed:%d passRate:%s%% apiRate:%s%% duration:%dms within30s:%s',
      s.total,
      s.passed,
      s.failed,
      s.passRate,
      s.apiSuccessRate,
      s.durationMs,
      s.within30s
    )

    const failed = (report.cases || []).filter((c) => c.status !== 'passed')
    for (const item of failed) {
      console.error(
        '[smoke-weapp] FAILED %s | %s | %s | repro: %s',
        item.id,
        item.name,
        item.error || item.actual,
        item.repro
      )
    }

    if (failed.length > 0) {
      const shot = path.join(__dirname, 'failure-' + report.runId + '.png')
      try {
        await miniProgram.screenshot({ path: shot })
        console.error('[smoke-weapp] screenshot =', shot)
      } catch (e) {
        // ignore
      }
    }

    process.exitCode = failed.length === 0 && s.within30s ? 0 : 1
  } finally {
    try {
      if (process.env.SMOKE_CLOSE_IDE === '1' && typeof miniProgram.close === 'function') {
        await miniProgram.close()
      } else if (typeof miniProgram.disconnect === 'function') {
        await miniProgram.disconnect()
      }
    } catch (e) {
      // ignore
    }
    try {
      child.kill()
    } catch (e) {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error('[smoke-weapp] ERROR', err && err.message ? err.message : err)
  process.exit(2)
})
