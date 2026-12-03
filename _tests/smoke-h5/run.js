const fs = require('fs')
const path = require('path')
const { chromium } = require('D:/pwtest/node_modules/playwright-core')

const BASE = 'http://127.0.0.1:10086'
const API = 'http://127.0.0.1:3001'
const OUT = path.join(__dirname, 'report.json')

async function main() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const logs = []
  page.on('console', (msg) => {
    if (logs.length < 80) logs.push(msg.type() + ': ' + msg.text().slice(0, 200))
  })
  page.on('pageerror', (err) => {
    if (logs.length < 80) logs.push('pageerror: ' + String((err && err.stack) || err).slice(0, 400))
  })

  // H5 开发服务器默认把 /v1 代理到生产；这里改为直连本地后端，避免 504
  await page.route('**/v1/**', async (route) => {
    try {
      const u = new URL(route.request().url())
      const target = API + u.pathname + u.search
      const res = await fetch(target, { method: route.request().method() })
      const buf = Buffer.from(await res.arrayBuffer())
      await route.fulfill({
        status: res.status,
        headers: { 'content-type': res.headers.get('content-type') || 'application/json' },
        body: buf
      })
    } catch (e) {
      await route.abort()
    }
  })

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(2500)
  await page.goto(BASE + '/#/smoke/pages/index/index', { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2500)

  const entered = await page.locator('text=核心功能冒烟测试').count()
  if (!entered) {
    console.log('ENTER_FAILED url=' + page.url())
    console.log('BODY=' + ((await page.locator('body').innerText()) || '').slice(0, 600))
    fs.writeFileSync(OUT, JSON.stringify({ logs, url: page.url() }, null, 2), 'utf8')
    await browser.close()
    process.exit(2)
  }

  console.log('ENTERED url=' + page.url())
  const buttons = await page.evaluate(() =>
    Array.from(document.querySelectorAll('button,taro-button-core')).map((b) => b.innerText)
  )
  console.log('BUTTONS=' + JSON.stringify(buttons))

  await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('button,taro-button-core')).find((b) =>
      (b.innerText || '').includes('开始冒烟测试')
    )
    if (el) el.click()
  })

  let raw = null
  const started = Date.now()
  while (Date.now() - started < 50000) {
    await page.waitForTimeout(1000)
    raw = await page.evaluate(() => localStorage.getItem('qaxqjt_smoke_last_report'))
    if (raw) break
  }

  const storage = await page.evaluate(() =>
    Object.keys(localStorage).filter((k) => /smoke/i.test(k)).map((k) => ({ k, v: String(localStorage.getItem(k)).slice(0, 200) }))
  )
  const bodyText = ((await page.locator('body').innerText().catch(() => '')) || '').slice(-800)

  let report = null
  if (raw) {
    try {
      report = JSON.parse(raw)
    } catch (e) {
      report = { parseError: String(e), raw: raw.slice(0, 500) }
    }
  }

  fs.writeFileSync(OUT, JSON.stringify({ report, logs, storage, bodyText, url: page.url() }, null, 2), 'utf8')
  console.log('REPORT_SAVED=' + OUT)
  console.log('LOGS=' + logs.length)
  console.log('STORAGE=' + JSON.stringify(storage.map((s) => s.k)))
  console.log('TAIL=' + bodyText.replace(/\s+/g, ' ').slice(-400))
  if (report && report.summary) {
    console.log(
      'SUMMARY=' +
        JSON.stringify({
          total: report.summary.total,
          passed: report.summary.passed,
          failed: report.summary.failed,
          rate: report.summary.passRate,
          api: report.summary.apiSuccessRate,
          duration: report.summary.durationMs,
          within30s: report.summary.within30s
        })
    )
    for (const item of report.cases || []) {
      if (item.status !== 'passed') console.log(`FAILED ${item.id} | ${item.name} | ${item.error || item.actual}`)
    }
  } else {
    console.log('NO_REPORT')
  }

  await browser.close()
}

main().catch((err) => {
  console.error('RUN_ERROR', err)
  process.exit(1)
})
