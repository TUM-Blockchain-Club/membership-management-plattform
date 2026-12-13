#!/usr/bin/env node
// Cold-cache lab benchmark for the main dashboard pages, desktop and throttled mobile.
// Reports the median of BENCH_RUNS navigations and fails when a median exceeds a
// budget (BENCH_BUDGET_TOTAL_KB, _IMAGE_KB, _JS_KB, _CLS): LCP, CLS, TBT, TTFB, time until page
// content is visible, DOM size, request counts and transferred bytes by type.
//
//   BENCH_URL=http://127.0.0.1:3000 BENCH_RUNS=3 pnpm bench:pages:browser
//
// Run against `pnpm build && pnpm start` with the localhost-only DEV_AUTH_BYPASS
// (see docs/maintenance/local-performance-benchmarking.md). Third-party analytics is
// blocked so it cannot dominate the numbers. Results are lab data, not field data.

// Playwright does not map Ubuntu 26.04 yet; see local-performance-benchmarking.md.
if (process.platform === 'linux') process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE ||= 'ubuntu24.04-x64'

const { chromium } = await import('@playwright/test')

const base = (process.env.BENCH_URL || 'http://127.0.0.1:3000').replace(/\/$/, '')
const runsPerPage = Number(process.env.BENCH_RUNS || '3')
const pages = (process.env.BENCH_PAGES || '/home,/members,/events').split(',')
const profiles = {
  desktop: { viewport: { width: 1440, height: 900 }, dpr: 2, cpu: 1, net: null },
  // Roughly a mid-range phone on a slow 4G connection.
  mobile: { viewport: { width: 390, height: 844 }, dpr: 3, cpu: 4, net: { latency: 150, down: (1.6 * 1024 * 1024) / 8, up: (750 * 1024) / 8 } },
}

// Per page and profile; a median above a budget fails the run (exit code 1).
// Today's pages sit at ~600 KB total, <150 KB images, 310-360 KB JS and CLS 0.
const budgets = {
  totalKB: Number(process.env.BENCH_BUDGET_TOTAL_KB || '1500'),
  imageKB: Number(process.env.BENCH_BUDGET_IMAGE_KB || '500'),
  jsKB: Number(process.env.BENCH_BUDGET_JS_KB || '400'),
  cls: Number(process.env.BENCH_BUDGET_CLS || '0.05'),
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

async function measure(browser, profile, pagePath) {
  const context = await browser.newContext({ viewport: profile.viewport, deviceScaleFactor: profile.dpr })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
  if (profile.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu })
  if (profile.net) {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: profile.net.latency, downloadThroughput: profile.net.down, uploadThroughput: profile.net.up,
    })
  }

  const requests = new Map()
  cdp.on('Network.responseReceived', (event) => requests.set(event.requestId, { type: event.type, bytes: 0 }))
  cdp.on('Network.loadingFinished', (event) => {
    const request = requests.get(event.requestId)
    if (request) request.bytes = event.encodedDataLength
  })

  await page.addInitScript(() => {
    window.__bench = { lcp: 0, cls: 0, tbt: 0 }
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__bench.lcp = entry.startTime }).observe({ type: 'largest-contentful-paint', buffered: true })
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__bench.cls += entry.value }).observe({ type: 'layout-shift', buffered: true })
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__bench.tbt += Math.max(0, entry.duration - 50) }).observe({ type: 'longtask', buffered: true })
  })
  await page.route(/plausible/, (route) => route.abort())

  const start = Date.now()
  await page.goto(base + pagePath, { waitUntil: 'domcontentloaded', timeout: 60000 })
  let contentMs = null
  const contentSelector = pagePath === '/members' ? '[data-member-card]' : 'main h1, main h2, main [data-slot=card]'
  try {
    await page.waitForSelector(contentSelector, { timeout: 30000 })
    contentMs = Date.now() - start
  } catch {}
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {})
  await page.waitForTimeout(1500)

  const metrics = await page.evaluate(() => ({
    ...window.__bench,
    ttfb: performance.getEntriesByType('navigation')[0].responseStart,
    dom: document.getElementsByTagName('*').length,
  }))
  const all = [...requests.values()]
  const sumKb = (list) => list.reduce((total, request) => total + request.bytes, 0) / 1024
  const images = all.filter((request) => request.type === 'Image')
  await context.close()

  return {
    ...metrics,
    contentMs,
    requests: all.length,
    totalKB: sumKb(all),
    images: images.length,
    imageKB: sumKb(images),
    jsKB: sumKb(all.filter((request) => request.type === 'Script')),
  }
}

// BENCH_CHROMIUM: a preinstalled Chromium when the bundled Playwright browser is not downloaded.
const browser = await chromium.launch(process.env.BENCH_CHROMIUM ? { executablePath: process.env.BENCH_CHROMIUM } : {})
const results = {}
for (const [profileName, profile] of Object.entries(profiles)) {
  for (const pagePath of pages) {
    const runs = []
    for (let index = 0; index < runsPerPage; index++) runs.push(await measure(browser, profile, pagePath))
    const summary = {}
    for (const key of Object.keys(runs[0])) {
      const value = median(runs.map((run) => run[key] ?? 0))
      summary[key] = key === 'cls' ? Number(value.toFixed(3)) : Math.round(value)
    }
    summary.lcpRange = [Math.round(Math.min(...runs.map((run) => run.lcp))), Math.round(Math.max(...runs.map((run) => run.lcp)))]
    results[`${profileName} ${pagePath}`] = summary
    console.error(profileName, pagePath, JSON.stringify(summary))
  }
}
await browser.close()

const failures = Object.entries(results).flatMap(([name, summary]) =>
  Object.entries(budgets)
    .filter(([key, limit]) => summary[key] > limit)
    .map(([key, limit]) => `${name}: ${key} ${summary[key]} > budget ${limit}`))
console.log(JSON.stringify({ base, runsPerPage, budgets, results, failures }, null, 2))
if (failures.length > 0) {
  console.error(`Over budget:\n${failures.join('\n')}`)
  process.exitCode = 1
}
