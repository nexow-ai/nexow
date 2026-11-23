// Reels feed: how many slides land without a useful picture, on simulated 4G.
// usage: node measure.mjs <label> [slides=12] [dwellMs=1500]
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
const require = createRequire('/Users/vincent/.npm/_npx/e41f203b7505f1fb/node_modules/')
const { chromium } = require('playwright-core')

const label = process.argv[2] || 'run'
const SLIDES = Number(process.argv[3] || 12)
const DWELL = Number(process.argv[4] || 1500)
const BASE = process.env.BASE || 'http://localhost:3100'
const OUT = new URL('./out/', import.meta.url).pathname
mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch({
  // System Chrome (Playwright's own Chromium crashes on this machine). Site isolation off
  // so the sandboxed widget frames share the page's network session and its 4G throttle,
  // as they did under --single-process in the first protocol.
  channel: 'chrome', headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--disable-site-isolation-trials', '--disable-features=IsolateSandboxedIframes,site-per-process']
})
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' })
  const page = await context.newPage()
  // The page (dev-mode modules) loads unthrottled; the scroll — what B.1 is about —
  // runs on simulated 4G, so every still / video / widget the swipes need comes
  // through a 4G pipe.
  await page.goto(`${BASE}/community?view=reels`, { waitUntil: 'networkidle', timeout: 180000 }).catch(() => {})
  await page.waitForSelector('[data-post-id]', { timeout: 60000 })
  await page.waitForTimeout(3000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  // "Fast 4G"-ish (Lighthouse mobile): 150 ms RTT, 1.6 Mbps down, 750 Kbps up.
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 })

  // What the reader sees on the slide currently snapped in view.
  const probe = () => page.evaluate(() => {
    const slides = [...document.querySelectorAll('[data-post-id]')]
    const vh = window.innerHeight
    const slide = slides.find((s) => { const r = s.getBoundingClientRect(); return Math.abs(r.top) < vh / 2 })
    if (!slide) return { id: null, useful: false, kind: 'none' }
    const loaded = new Set(performance.getEntriesByType('resource').filter((e) => e.responseEnd > 0).map((e) => e.name))
    const imgs = [...slide.querySelectorAll('img')].filter((i) => i.getBoundingClientRect().width > 100 && !i.closest('.widget-cover') && getComputedStyle(i).visibility !== 'hidden' && parseFloat(getComputedStyle(i).opacity) >= 0.5)
    const videos = [...slide.querySelectorAll('video')]
    const iframes = [...slide.querySelectorAll('iframe')]
    const kind = iframes.length || slide.querySelector('[class*="widget"]') ? 'widget' : videos.length ? 'video' : imgs.length ? 'image' : 'text'
    const imgOk = imgs.some((i) => i.complete && i.naturalWidth > 0)
    const videoOk = videos.some((v) => v.readyState >= 2 || (v.poster && loaded.has(v.poster)))
    const frameOk = iframes.length > 0 && !slide.querySelector('[role="status"]')
    const textOnly = !imgs.length && !videos.length && !iframes.length && !slide.querySelector('[class*="widget"]')
    return { id: slide.dataset.postId, kind, useful: imgOk || videoOk || frameOk || textOnly, live: kind === 'widget' ? frameOk : (kind === 'video' ? videos.some((v) => v.readyState >= 2) : true), frames: document.querySelectorAll('iframe').length, videosInDom: document.querySelectorAll('video').length }
  })

  const rows = []
  for (let i = 0; i < SLIDES; i++) {
    await page.evaluate(() => {
      const slide = document.querySelector('[data-post-id]')
      let el = slide?.parentElement
      while (el && !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) el = el.parentElement
      el?.scrollBy({ top: slide.getBoundingClientRect().height, behavior: 'smooth' })
    })
    const t0 = Date.now()
    await page.waitForTimeout(350) // the snap animation
    const atLanding = await probe()
    let ttup = atLanding.useful ? 0 : null
    let ttlive = atLanding.live ? 0 : null
    while ((ttup === null || ttlive === null) && Date.now() - t0 < DWELL + 6000) {
      await page.waitForTimeout(100)
      const p = await probe()
      if (ttup === null && p.useful) ttup = Date.now() - t0 - 350
      if (ttlive === null && p.live) ttlive = Date.now() - t0 - 350
    }
    rows.push({ i, ...atLanding, msToUseful: ttup, msToLive: ttlive })
    const spent = Date.now() - t0
    if (spent < DWELL) await page.waitForTimeout(DWELL - spent)
  }
  const blank = rows.filter((r) => !r.useful).length
  const waits = rows.map((r) => r.msToUseful ?? 5000)
  const summary = {
    label, slides: rows.length, blankAtLanding: blank,
    meanMsToUseful: Math.round(waits.reduce((a, b) => a + b, 0) / waits.length),
    maxMsToUseful: Math.max(...waits),
    liveAtLanding: rows.filter((r) => r.live).length,
    meanMsToLive: Math.round(rows.map((r) => r.msToLive ?? 6000).reduce((a, b) => a + b, 0) / rows.length),
    maxIframes: Math.max(...rows.map((r) => r.frames)), maxVideosInDom: Math.max(...rows.map((r) => r.videosInDom))
  }
  writeFileSync(`${OUT}${label}.json`, JSON.stringify({ summary, rows }, null, 2))
  console.log(JSON.stringify(summary))
  console.table(rows)
} finally {
  await browser.close()
}
