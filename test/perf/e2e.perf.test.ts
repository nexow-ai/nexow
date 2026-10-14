// @vitest-environment node
//
// End-to-end performance suite: drives a real Chrome against a running Nexow and measures what
// a user feels — cold load, workspace paint, panel open/close, canvas drag/resize, screen
// switching, idle cost, and how all of it scales with widget count.
//
//   bun run test:perf:e2e                       # against http://localhost:3000 (dev budgets)
//   PERF_URL=http://localhost:3100 bun run test:perf:e2e
//
// Knobs (all env):
//   PERF_E2E=1            required — the suite is skipped otherwise (it needs a server + Chrome)
//   PERF_URL              app origin (default http://localhost:3000)
//   PERF_PROFILE          persistent signed-in Chrome profile dir (see scripts/perf-audit.mjs --login)
//   PERF_CPU              CPU throttle factor, e.g. 4 for a mid phone (default 1)
//   PERF_RUNS             cold-load repetitions (default 3)
//   PERF_WIDGETS          widget counts for the scaling curve (default 1,6,12,24)
//   PERF_BUDGET_SCALE     multiply every budget — use 2-3 against `nuxt dev`
//   PERF_STRICT=1         fail the run on any BAD finding (default: report only)
//   PERF_ALLOW_SEED=1     allow seeding screens into a REAL signed-in account (off by default)
//   PERF_HEADED=1         show the browser
//
// See docs/perf-e2e.md for how to read the report and what each scenario can tell you.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchChrome, Page, sleep, type Browser } from './lib/cdp'
import { formatFindings, writeReport } from './lib/report'
import {
  BASE_URL, drag, initScript, loadApp, measure, rectOf, removeScreen, seedScreen, widgetCounts,
  type Auth, type Gesture
} from './lib/session'
import { BUDGETS, finding, median, round, type Finding } from './lib/stats'

const RUN = process.env.PERF_E2E === '1'
const RUNS = Number(process.env.PERF_RUNS || 3)
const CPU = Number(process.env.PERF_CPU || 1)
const PROFILE = process.env.PERF_PROFILE || undefined
const COUNTS = (process.env.PERF_WIDGETS || '1,6,12,24').split(',').map(Number).filter(Boolean)

const findings: Finding[] = []
const raw: Record<string, unknown> = {}
const add = (...f: Finding[]) => findings.push(...f)

/** Grade the numbers every gesture shares. */
function gestureFindings(scenario: string, g: Gesture, hint: Record<string, string> = {}): Finding[] {
  return [
    finding(scenario, 'interaction', g.worstEventMs, hint.interaction),
    finding(scenario, 'frameP95', g.frameP95, hint.frame ?? `script ${g.scriptMs}ms · layout ${g.layoutMs}ms (${g.layouts}×) · style ${g.styleMs}ms (${g.styleRecalcs}×)`),
    finding(scenario, 'droppedPct', g.droppedPct),
    finding(scenario, 'longTaskMs', g.longTaskMs, g.longTasks ? `${g.longTasks} long task(s)` : undefined)
  ]
}

describe.skipIf(!RUN)('e2e performance', () => {
  let browser: Browser
  let page: Page
  let auth: Auth = 'wall'
  const cleanup: string[] = []

  beforeAll(async () => {
    browser = await launchChrome({ profile: PROFILE, headless: process.env.PERF_HEADED !== '1' })
    page = await Page.open(browser)
    await page.addInitScript(initScript)
    await page.clearCache(true)
    if (CPU > 1) await page.throttle(CPU)
  }, 60_000)

  afterAll(async () => {
    if (page && auth === 'dev-bypass') for (const id of cleanup) await removeScreen(page, id)
    const file = await writeReport(process.env.PERF_LABEL || new URL(BASE_URL).port || 'run', {
      at: new Date().toISOString(), url: BASE_URL, auth, cpuThrottle: CPU, budgetScale: process.env.PERF_BUDGET_SCALE || 1,
      findings, raw
    })
    console.log(formatFindings(findings) + `  report: ${file}\n`)
    await browser?.close()
    if (process.env.PERF_STRICT === '1') {
      expect(findings.filter(f => f.grade === 'BAD'), 'BAD findings (see report above)').toEqual([])
    }
  }, 60_000)

  // ---------------------------------------------------------------------------------------
  it('cold load: paint metrics, boot breakdown, payload', async () => {
    const runs: Record<string, number>[] = []
    let bootTrace: string | null = null
    for (let i = 0; i < RUNS; i++) {
      // A fresh browser per run: nothing carried over but the (optional) signed-in profile.
      const b = await launchChrome({ profile: PROFILE, headless: process.env.PERF_HEADED !== '1' })
      try {
        const p = await Page.open(b)
        await p.addInitScript(initScript)
        await p.clearCache(true)
        if (CPU > 1) await p.throttle(CPU)
        const r = await loadApp(p, { profile: !!PROFILE })
        // Let boot finish: the app prints its trace line when the workspace has painted.
        await p.waitFor('window.__perf.bootTrace', 90_000, 'boot trace line').catch(() => {})
        await sleep(2000)
        const m = await p.eval<Record<string, number | string | null>>(`(() => {
          const P = window.__perf, nav = performance.getEntriesByType('navigation')[0] || {};
          const res = performance.getEntriesByType('resource');
          const tbt = P.longTasks.filter(t => t.start + t.duration > P.fcp).reduce((a, t) => a + Math.max(0, t.duration - 50), 0);
          return { fcp: P.fcp, lcp: P.lcp, cls: P.cls, tbt, appReady: P.bootAt, ttfb: nav.responseStart || 0,
            requests: res.length, kb: res.reduce((a, r) => a + (r.encodedBodySize || 0), 0) / 1024,
            heapMb: (performance.memory?.usedJSHeapSize || 0) / 1048576,
            nodes: document.getElementsByTagName('*').length, trace: P.bootTrace }
        })()`)
        runs.push({ ...(m as Record<string, number>), headerAt: r.headerAt ?? 0 })
        bootTrace ||= (m.trace as string | null) ?? null
        if (i === 0) auth = r.auth
      } finally {
        await b.close()
      }
    }
    const med = (k: string) => median(runs.map(r => r[k] ?? 0))
    raw.coldLoad = { runs, bootTrace }
    const s = `cold load (${auth}, median of ${RUNS})`
    add(
      finding(s, 'fcp', med('fcp')),
      finding(s, 'lcp', med('lcp'), 'SPA shell: LCP ≈ time to boot the JS bundle'),
      finding(s, 'cls', med('cls')),
      finding(s, 'tbt', med('tbt'), 'main-thread blocking while the bundle boots/hydrates'),
      finding(s, 'appReady', med('appReady'), bootTrace ?? 'no [nexow] boot line captured (auth wall, or boot never finished)'),
      finding(s, 'domNodes', med('nodes')),
      finding(s, 'heapMb', med('heapMb'))
    )
    expect(runs.length).toBe(RUNS)
  }, 600_000)

  // ---------------------------------------------------------------------------------------
  it('workspace: reaches a usable canvas', async () => {
    const r = await loadApp(page, { profile: !!PROFILE })
    auth = r.auth
    raw.auth = auth
    if (auth === 'wall') {
      console.warn('[perf] stuck on the auth wall — workspace scenarios will be skipped. Sign a profile in with\n' +
        '  node scripts/perf-audit.mjs --login --profile .perf/profile   and rerun with PERF_PROFILE=.perf/profile,\n' +
        '  or point PERF_URL at a `nuxt dev` server (wall bypass).')
      return
    }
    // Every box should end up with a sandbox frame; time how long that takes after the header.
    const t0 = Date.now()
    const counts0 = await widgetCounts(page)
    await page.waitFor(`(() => { const b = document.querySelectorAll('[data-widget-id]'); const f = document.querySelectorAll('[data-widget-id] iframe'); return b.length > 0 && f.length >= b.length })()`, 120_000, 'every widget box has a mounted frame').catch(() => {})
    const painted = Date.now() - t0
    const counts = await widgetCounts(page)
    raw.workspace = { counts0, counts, paintedAfterHeaderMs: painted, headerAt: r.headerAt }
    add(finding(`workspace (${auth})`, 'workspaceReady', (r.headerAt ?? 0) + painted,
      `${counts.frames}/${counts.boxes} widget frames mounted; header at ${round(r.headerAt ?? 0)}ms`))
    expect(page.consoleErrors.filter(e => !/ResizeObserver/.test(e))).toEqual([])
  }, 300_000)

  // ---------------------------------------------------------------------------------------
  it('panels: open and close every panel', async () => {
    if (auth === 'wall') return
    const ids = await page.eval<string[]>(`[...document.querySelectorAll('[data-panel-toggle]')].map(e => e.dataset.panelToggle).filter(id => id !== 'panels')`)
    raw.panelIds = ids
    for (const id of ids) {
      const sel = `[data-panel-toggle="${id}"]`
      const rect = await rectOf(page, sel)
      if (!rect) continue
      const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2
      const opens: Gesture[] = [], closes: Gesture[] = []
      for (let i = 0; i < 3; i++) {
        opens.push(await measure(page, `open ${id}`, () => page.click(cx, cy), 500))
        closes.push(await measure(page, `close ${id}`, () => page.click(cx, cy), 500))
      }
      // Worst of three: one slow open is the one a user remembers.
      const worstOf = (gs: Gesture[]) => gs.reduce((a, b) => (b.worstEventMs + b.longTaskMs > a.worstEventMs + a.longTaskMs ? b : a))
      const o = worstOf(opens), c = worstOf(closes)
      raw[`panel:${id}`] = { opens, closes }
      add(
        finding(`panel "${id}" open`, 'panelToggle', o.worstEventMs, `script ${o.scriptMs}ms · layout ${o.layoutMs}ms · +${o.nodesDelta} nodes`),
        finding(`panel "${id}" open`, 'longTaskMs', o.longTaskMs),
        finding(`panel "${id}" open`, 'droppedPct', o.droppedPct),
        finding(`panel "${id}" close`, 'panelToggle', c.worstEventMs, `script ${c.scriptMs}ms · layout ${c.layoutMs}ms · ${c.nodesDelta} nodes`),
        finding(`panel "${id}" close`, 'longTaskMs', c.longTaskMs)
      )
    }
  }, 300_000)

  it('panels: open/close churn does not leak', async () => {
    if (auth === 'wall') return
    const ids = ((raw.panelIds as string[]) ?? []).slice(0, 4)
    if (!ids.length) return
    const cdp = browser.cdp
    const gc = () => cdp.send('HeapProfiler.collectGarbage', {}, page.sessionId).catch(() => {})
    await gc(); await sleep(300)
    const before = await page.metrics()
    for (let i = 0; i < 8; i++) {
      for (const id of ids) {
        const r = await rectOf(page, `[data-panel-toggle="${id}"]`)
        if (!r) continue
        await page.click(r.x + r.w / 2, r.y + r.h / 2); await sleep(220)
        await page.click(r.x + r.w / 2, r.y + r.h / 2); await sleep(220)
      }
    }
    await sleep(800); await gc(); await sleep(300)
    const after = await page.metrics()
    const pct = (a: number, b: number) => (a > 0 ? ((b - a) / a) * 100 : 0)
    raw.churn = { before, after }
    const s = `churn: ${ids.length} panels × 8 cycles`
    add(
      finding(s, 'leakPct', pct(before.Nodes!, after.Nodes!), `${before.Nodes} → ${after.Nodes} DOM nodes — a panel that does not unmount fully`),
      finding(s, 'leakPct', pct(before.JSEventListeners!, after.JSEventListeners!), `${before.JSEventListeners} → ${after.JSEventListeners} listeners — a missing onUnmounted/removeEventListener`),
      finding(s, 'leakPct', pct(before.JSHeapUsedSize!, after.JSHeapUsedSize!), `heap ${round(before.JSHeapUsedSize! / 1048576)} → ${round(after.JSHeapUsedSize! / 1048576)} MB after GC`)
    )
  }, 300_000)

  // ---------------------------------------------------------------------------------------
  it('canvas: drag and resize a widget', async () => {
    if (auth === 'wall') return
    const hdr = await rectOf(page, '[data-widget-id] .widget-hdr')
    if (!hdr) { console.warn('[perf] no widget on the active screen — canvas gestures skipped'); return }
    const x = hdr.x + Math.min(60, hdr.w / 3), y = hdr.y + hdr.h / 2
    const drags: Gesture[] = []
    for (let i = 0; i < 3; i++) {
      drags.push(await measure(page, 'drag', () => drag(page, x, y, x + 260, y + 140), 600))
      const back = await rectOf(page, '[data-widget-id] .widget-hdr')
      if (back) drags.push(await measure(page, 'drag back', () => drag(page, back.x + Math.min(60, back.w / 3), back.y + back.h / 2, x, y), 600))
    }
    raw.drag = drags
    const w = drags.reduce((a, b) => (b.frameP95 > a.frameP95 ? b : a))
    const counts = await widgetCounts(page)
    add(...gestureFindings(`drag a widget (${counts.boxes} on screen)`, w, {
      frame: `worst of ${drags.length}: script ${w.scriptMs}ms · layout ${w.layoutMs}ms (${w.layouts}×) · style ${w.styleMs}ms (${w.styleRecalcs}×) — a drag should not relayout every frame`
    }))

    // Resize from the bottom-right corner grip.
    const box = await rectOf(page, '[data-widget-id]')
    if (box) {
      const gx = box.x + box.w, gy = box.y + box.h
      const rs = await measure(page, 'resize', () => drag(page, gx, gy, gx + 140, gy + 90), 600)
      raw.resize = rs
      add(...gestureFindings(`resize a widget (${counts.boxes} on screen)`, rs))
    }
  }, 300_000)

  it('canvas: zoom with the wheel', async () => {
    if (auth === 'wall') return
    const cv = await rectOf(page, '[data-nexow-dashboard-canvas]')
    if (!cv) return
    const cx = cv.x + cv.w / 2, cy = cv.y + cv.h / 2
    const g = await measure(page, 'zoom', async () => {
      for (let i = 0; i < 12; i++) {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: i < 6 ? -120 : 120, modifiers: 2 })
        await sleep(30)
      }
    }, 500)
    raw.zoom = g
    add(...gestureFindings('zoom the canvas (ctrl+wheel)', g))
  }, 120_000)

  // ---------------------------------------------------------------------------------------
  it('screens: switch between tabs', async () => {
    if (auth === 'wall') return
    const n = await page.eval<number>(`document.querySelectorAll('.chrome-tab-screen').length`)
    if (n < 2) { console.warn('[perf] fewer than 2 screens — switching skipped'); return }
    const gs: Gesture[] = []
    for (let i = 0; i < Math.min(n * 2, 8); i++) {
      const r = await rectOf(page, '.chrome-tab-screen', i % n)
      if (!r) continue
      gs.push(await measure(page, `switch ${i % n}`, () => page.click(r.x + r.w / 2, r.y + r.h / 2), 700))
    }
    raw.screenSwitch = gs
    const w = gs.reduce((a, b) => (b.longTaskMs + b.worstEventMs > a.longTaskMs + a.worstEventMs ? b : a))
    add(
      finding(`screen switch (${n} screens)`, 'screenSwitch', w.worstEventMs + w.longTaskMs, `script ${w.scriptMs}ms · layout ${w.layoutMs}ms · ${w.nodesDelta} nodes — off-screen screens should stay mounted-and-cheap`),
      finding(`screen switch (${n} screens)`, 'droppedPct', w.droppedPct)
    )
  }, 180_000)

  // ---------------------------------------------------------------------------------------
  it('idle: cost of a workspace that is doing nothing', async () => {
    if (auth === 'wall') return
    await sleep(1000)
    const g = await measure(page, 'idle 5s', () => sleep(5000), 0)
    raw.idle = g
    const busy = (g.taskMs / g.wallMs) * 100
    add(
      finding('idle workspace (5s)', 'idleCpuPct', busy, `script ${g.scriptMs}ms · layout ${g.layoutMs}ms · style ${g.styleMs}ms — if high, profile CSS animations & timers first`),
      finding('idle workspace (5s)', 'droppedPct', g.droppedPct)
    )
    const m = await page.metrics()
    add(
      finding('idle workspace (5s)', 'domNodes', m.Nodes!),
      finding('idle workspace (5s)', 'heapMb', m.JSHeapUsedSize! / 1048576)
    )
  }, 60_000)

  // ---------------------------------------------------------------------------------------
  it('scaling: mount, drag and idle cost vs. widget count', async () => {
    if (auth === 'wall') return
    if (auth === 'profile' && process.env.PERF_ALLOW_SEED !== '1') {
      console.warn('[perf] scaling curve skipped: seeding would write screens into a real signed-in account (PERF_ALLOW_SEED=1 to allow)')
      return
    }
    const curve: { n: number, mountMs: number, heapMb: number, nodes: number, dragP95: number, dragDropped: number, idleCpu: number }[] = []
    let prev: { n: number, mountMs: number } | null = null
    for (const n of COUNTS) {
      const t0 = Date.now()
      const id = await seedScreen(page, `perf-${n}`, n)
      if (!id) { console.warn('[perf] seeding unavailable on this build (needs nuxt dev) — scaling skipped'); return }
      cleanup.push(id)
      await page.waitFor(`document.querySelectorAll('[data-widget-id] iframe').length >= ${n}`, 120_000, `${n} widget frames`).catch(() => {})
      const mountMs = Date.now() - t0
      await sleep(1500)
      const hdr = await rectOf(page, '[data-widget-id] .widget-hdr')
      let dragP95 = 0, dragDropped = 0
      if (hdr) {
        const x = hdr.x + Math.min(40, hdr.w / 3), y = hdr.y + hdr.h / 2
        const g = await measure(page, `drag @${n}`, () => drag(page, x, y, x + 200, y + 120), 500)
        dragP95 = g.frameP95; dragDropped = g.droppedPct
      }
      const idle = await measure(page, `idle @${n}`, () => sleep(3000), 0)
      const m = await page.metrics()
      const row = { n, mountMs, heapMb: round(m.JSHeapUsedSize! / 1048576), nodes: m.Nodes!, dragP95, dragDropped, idleCpu: round((idle.taskMs / idle.wallMs) * 100, 1) }
      curve.push(row)
      const s = `scaling @ ${n} widgets`
      add(
        finding(s, 'workspaceReady', mountMs, 'seed → every widget frame mounted'),
        finding(s, 'frameP95', dragP95, `drag with ${n} widgets on the canvas`),
        finding(s, 'idleCpuPct', row.idleCpu),
        finding(s, 'heapMb', row.heapMb)
      )
      if (prev && n > prev.n) {
        add(finding(s, 'perWidgetMs', (mountMs - prev.mountMs) / (n - prev.n), 'marginal mount cost — superlinear growth means a queue/stagger bottleneck'))
      }
      prev = { n, mountMs }
    }
    raw.scaling = curve
    console.table(curve)
  }, 900_000)

  it('sanity: budgets are sorted', () => {
    for (const b of Object.values(BUDGETS)) expect(b.good).toBeLessThanOrEqual(b.poor)
  })
})
