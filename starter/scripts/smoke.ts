#!/usr/bin/env node
/**
 * SMOKE — do the ten examples actually work?
 *
 *   bun run dev                                     # in another terminal
 *   bun run starter:smoke --headed                  # first run: sign in, session persists
 *   bun run starter:smoke                           # headless, exits non-zero on any issue
 *   bun run starter:smoke --url http://localhost:3001 --settle 20000
 *
 * Widget code is model-authored, and the failures that matter are invisible to a
 * reviewer reading it: a module that throws on boot, an animation loop that re-arms
 * twice a frame (which takes the WHOLE page to "Page Unresponsive" for every reader who
 * scrolls past it), a widget whose empty-data branch draws nothing at all. All three
 * show up within seconds of RUNNING the code, which is the only way to see them — so
 * this runs the pack the way a user does and reports what the run revealed.
 *
 * HOW IT MEASURES. Every widget's sandbox posts its logs to the host window
 * (`{__nexow:true, type:'log'}`) and rasterizes itself on `capture:request` — the same
 * two channels the app's own publish-time check uses. This taps them from the page and
 * feeds the result to `smokeVerdict()`, the same pure verdict function, so a widget that
 * passes here passes for the same reasons it would pass in the app.
 *
 * WHAT IT NEEDS. A running dev server, Chrome, and puppeteer-core. The repo has no
 * browser driver on purpose (nothing else needs one), so install it where you like:
 *
 *   bun add -d puppeteer-core           # or: npm i -g puppeteer-core
 *
 * The browser profile lives in `starter/.smoke/profile` and is reused, so signing in
 * once with --headed is enough — the app is auth-walled and there is no guest path.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { smokeVerdict, type SmokeVerdict } from '../../app/widgets/smokeTest'
import { PACK_DIR, presentSlugs, readWidget } from './lib/pack'

const args = process.argv.slice(2)
const headed = args.includes('--headed')
const OUT_DIR = resolve(PACK_DIR, '.smoke')

function arg(name: string, fallback: string): string {
  const i = args.indexOf(name)
  return i >= 0 ? (args[i + 1] ?? fallback) : fallback
}

const URL = arg('--url', 'http://localhost:3000')
const SETTLE_MS = Number(arg('--settle', '14000'))
const CHROME = arg('--chrome', process.env.CHROME_PATH || '/usr/bin/google-chrome')

/** One widget as the page saw it. */
interface Observed {
  widgetId: string
  title: string
  logs: { level: string; message: string; at: number }[]
  captured: boolean
  screenshot: string | null
}

// ---------------------------------------------------------------------------
// The page side: tap the bridge, then ask every widget to rasterize itself.
// ---------------------------------------------------------------------------

/** Installed before anything mounts, so no log is missed. Keeps the raw
 *  MessageEventSource so each entry can be attributed to its iframe later. */
const TAP = `
window.__nexowSmoke = { raw: [], captures: new Map() }
window.addEventListener('message', (e) => {
  const m = e.data
  if (!m || m.__nexow !== true) return
  if (m.type === 'log' || m.type === 'error') {
    window.__nexowSmoke.raw.push({
      source: e.source,
      level: m.type === 'error' ? 'error' : String(m.level || 'log'),
      message: String(m.message == null ? '' : m.message),
      at: Date.now()
    })
  } else if (m.type === 'capture:result') {
    const pending = window.__nexowSmoke.captures.get(m.reqId)
    if (pending) { window.__nexowSmoke.captures.delete(m.reqId); pending(m) }
  }
})
`

/** Runs in the page: collect logs per widget and make each one rasterize itself.
 *  A capture that never comes back is the app's own definition of "never became
 *  capturable", which is what blank-render detection rests on. */
const COLLECT = `
async () => {
  const boxes = Array.from(document.querySelectorAll('[data-widget-id]'))
  const out = []
  for (const box of boxes) {
    const iframe = box.querySelector('iframe')
    if (!iframe || !iframe.contentWindow) continue
    const widgetId = box.getAttribute('data-widget-id') || ''
    const title = (box.querySelector('[data-widget-title]')?.textContent
      || box.querySelector('header')?.textContent
      || '').trim()
    const logs = window.__nexowSmoke.raw
      .filter((r) => r.source === iframe.contentWindow)
      .map((r) => ({ level: r.level, message: r.message, at: r.at }))

    const reqId = 'smoke-' + Math.random().toString(36).slice(2)
    const result = await new Promise((done) => {
      const timer = setTimeout(() => { window.__nexowSmoke.captures.delete(reqId); done(null) }, 8000)
      window.__nexowSmoke.captures.set(reqId, (m) => { clearTimeout(timer); done(m) })
      iframe.contentWindow.postMessage(
        { __nexow: true, type: 'capture:request', reqId, opts: { pixelRatio: 1 } },
        '*'
      )
    })
    out.push({
      widgetId,
      title,
      logs,
      captured: !!(result && result.dataUrl && !result.error),
      screenshot: (result && result.dataUrl) || null
    })
  }
  return out
}
`

// ---------------------------------------------------------------------------

async function loadPuppeteer() {
  try {
    return (await import('puppeteer-core')).default
  } catch {
    console.error('puppeteer-core is not installed. Run `bun add -d puppeteer-core` (or install it globally) and retry.')
    process.exit(1)
  }
}

/** Cookie splash, overlays, welcome modal — everything between a cold load and the
 *  canvas. Tolerant by design: each step is optional and clicking one can navigate. */
async function clearOverlays(page: any) {
  for (const label of ['Accept', 'Continue locally', 'Got it']) {
    try {
      const clicked = await page.evaluate((text: string) => {
        const button = Array.from(document.querySelectorAll('button'))
          .find((b) => (b.textContent || '').trim() === text)
        if (!button) return false
        button.click()
        return true
      }, label)
      if (clicked) await new Promise((r) => setTimeout(r, 600))
    } catch {
      // A click that navigates kills the evaluate; the next poll picks up where it left off.
    }
  }
  try {
    await page.keyboard.press('Escape')
  } catch {
    /* no focused document yet */
  }
}

async function main() {
  const slugs = presentSlugs()
  if (!slugs.length) {
    console.error('starter/widgets is empty — nothing to smoke. Capture a widget with `starter:pull` first.')
    process.exit(1)
  }
  // The report should name the folder, not a random widget id. The header carries the
  // title next to badge icons, so match by CONTAINMENT rather than equality —
  // longest title first, so "Weather" never claims "Weather forecast"'s box.
  const titles = slugs
    .map((slug) => ({ slug, title: readWidget(slug).template.title.trim().toLowerCase() }))
    .sort((a, b) => b.title.length - a.title.length)
  const slugFor = (headerText: string): string | undefined => {
    const text = headerText.toLowerCase()
    return titles.find((t) => t.title && text.includes(t.title))?.slug
  }

  const puppeteer = await loadPuppeteer()
  mkdirSync(OUT_DIR, { recursive: true })
  const profile = resolve(OUT_DIR, 'profile')

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: headed ? false : 'new',
    userDataDir: profile,
    args: ['--no-sandbox', '--window-size=1600,1000'],
    defaultViewport: { width: 1600, height: 1000 }
  })

  try {
    const page = await browser.newPage()
    await page.evaluateOnNewDocument(TAP)
    // networkidle never fires: the app holds live sockets.
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 })

    for (let i = 0; i < 10; i++) {
      await clearOverlays(page)
      const ready = await page.evaluate(() => !!document.querySelector('header.chrome-header'))
      if (ready) break
      await new Promise((r) => setTimeout(r, 1500))
    }

    const onCanvas = await page.evaluate(() => document.querySelectorAll('[data-widget-id]').length)
    if (!onCanvas) {
      console.error('No widgets on the canvas.')
      console.error(headed
        ? 'Sign in, add the examples from Settings → General, then re-run.'
        : 'Run once with --headed to sign in and seed the pack (the profile is reused).')
      process.exit(1)
    }

    console.log(`Running ${onCanvas} widget(s) for ${SETTLE_MS}ms…`)
    await new Promise((r) => setTimeout(r, SETTLE_MS))

    const observed = (await page.evaluate(COLLECT)) as Observed[]
    const report: { slug: string; title: string; verdict: SmokeVerdict }[] = []
    let failures = 0

    for (const widget of observed) {
      const slug = slugFor(widget.title) ?? (widget.title || widget.widgetId)
      const verdict = smokeVerdict(
        widget.logs.map((l) => ({
          level: l.level === 'error' || l.level === 'warn' ? l.level : ('log' as const),
          message: l.message,
          time: l.at
        })),
        widget.captured
      )
      report.push({ slug, title: widget.title, verdict })
      if (widget.screenshot) {
        const base64 = widget.screenshot.split(',')[1] ?? ''
        writeFileSync(resolve(OUT_DIR, `${slug}.png`), Buffer.from(base64, 'base64'))
      }
      if (verdict.ok) {
        console.log(`  ✓ ${slug}`)
      } else {
        failures++
        console.log(`  ✗ ${slug}`)
        for (const issue of verdict.issues) {
          console.log(`      ${issue.code}${issue.detail ? `: ${issue.detail}` : ''}`)
        }
      }
    }

    writeFileSync(resolve(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
    // Placed but never mounted: a widget that fails to materialise reports nothing at
    // all, which would otherwise read as a pass.
    const seen = new Set(report.map((r) => r.slug))
    for (const slug of slugs) {
      if (!seen.has(slug)) {
        failures++
        console.log(`  ✗ ${slug} — never mounted (not on the canvas)`)
      }
    }

    console.log(`\n${report.length - failures}/${slugs.length} clean · report + screenshots in starter/.smoke`)
    if (failures) process.exit(1)
  } finally {
    await browser.close()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
