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
//   PERF_EMAIL/PASSWORD   sign in through the wall (works against production builds)
//   PERF_PROFILE          persistent signed-in Chrome profile dir (see scripts/perf-audit.mjs --login)
//   PERF_CPU              CPU throttle factor, e.g. 4 for a mid phone (default 1)
//   PERF_RUNS             cold-load repetitions (default 3)
//   PERF_WIDGETS          widget counts for the scaling curve (default 1,6,12,24)
//   PERF_WIDGET_TICK=0    seed widgets with no timer (isolates the runtime's per-widget overhead)
//   PERF_BUDGET_SCALE     multiply every budget — use 2-3 against `nuxt dev`
//   PERF_STRICT=1         fail the run on any BAD finding (default: report only)
//   PERF_ALLOW_SEED=1     allow seeding screens into a REAL signed-in account (off by default)
//   PERF_HEADED=1         show the browser
//   PERF_GPU=0            software raster in headless (default is GPU — software frame numbers are ~2x worse)
//
// See docs/perf-e2e.md for how to read the report and what each scenario can tell you.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchChrome, Page, sleep, type Browser } from './lib/cdp'
import { animationCensus, animationCost, profiled, traced } from './lib/profile'
import { formatFindings, writeReport } from './lib/report'
import {
  BASE_URL, calibrate, clearOverlays, detectScope, drag, inScope, initScript, loadApp, measure, rectOf, removeScreen, seedScreen, widgetCounts,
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

/**
 * Click a panel's header toggle. The toggles MOVE when a panel opens (the header reflows with the
 * push layout), so the rect is re-read for every click, and the resulting open state is checked —
 * a click that lands on nothing would otherwise be timed as a suspiciously fast "interaction".
 */
async function togglePanel(page: Page, id: string, wantOpen: boolean) {
  // A late modal (badge, bonus) can land on top of the header mid-run and swallow the click.
  const isNow = `document.querySelector('[data-panel-toggle="${id}"]')?.classList.contains('chrome-tab-panel--active') === ${wantOpen}`
  // The header toggles move while a panel slides, so a click can land on the old position. One
  // retry after the row settles; a click that STILL does nothing is a real failure.
  for (let attempt = 0; attempt < 2; attempt++) {
    await clearOverlays(page)
    if (attempt) await settlePanels(page)
    if (await page.eval<boolean>(isNow)) return
    const r = await rectOf(page, `[data-panel-toggle="${id}"]`)
    if (!r) throw new Error(`no toggle for panel "${id}"`)
    await page.click(r.x + r.w / 2, r.y + r.h / 2)
    if (await page.waitFor(isNow, 3000, `panel ${id}`).then(() => true, () => false)) return
  }
  throw new Error(`panel "${id}" did not ${wantOpen ? 'open' : 'close'} after a click`)
}

/** Wait until the header toggles stop moving (a closing panel reflows them for ~260ms). */
async function settlePanels(page: Page) {
  let prev = ''
  for (let i = 0; i < 40; i++) {
    const now = await page.eval<string>(`[...document.querySelectorAll('[data-panel-toggle]')].map(e => Math.round(e.getBoundingClientRect().left)).join(',')`)
    if (now === prev) return
    prev = now
    await sleep(120)
  }
}

describe.skipIf(!RUN)('e2e performance', () => {
  let browser: Browser
  let page: Page
  let auth: Auth = 'wall'
  let loaded: Awaited<ReturnType<typeof loadApp>>
  const cleanup: string[] = []

  beforeAll(async () => {
    browser = await launchChrome({ profile: PROFILE, headless: process.env.PERF_HEADED !== '1' })
    page = await Page.open(browser)
    await page.addInitScript(initScript)
    await page.clearCache(true)
    if (CPU > 1) await page.throttle(CPU)
    raw.vsyncMs = await calibrate(page)
    // Every scenario below starts from the same loaded workspace, so any one can run alone (-t).
    loaded = await loadApp(page, { profile: !!PROFILE })
    auth = loaded.auth
    raw.auth = auth
    if (auth === 'wall') {
      console.warn('[perf] stuck on the auth wall — workspace scenarios will be skipped. Sign a profile in with\n' +
        '  node scripts/perf-audit.mjs --login --profile .perf/profile   and rerun with PERF_PROFILE=.perf/profile,\n' +
        '  or point PERF_URL at a `nuxt dev` server (wall bypass).')
    }
  }, 600_000)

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
            nodes: document.getElementsByTagName('*').length, trace: P.bootTrace, shifts: JSON.stringify([...P.shifts].sort((a, b) => b.value - a.value).slice(0, 5)) }
        })()`)
        runs.push({ ...(m as Record<string, number>), headerAt: r.headerAt ?? 0, usableAt: r.usableAt ?? 0 })
        bootTrace ||= (m.trace as string | null) ?? null
        void r
      } finally {
        await b.close()
      }
    }
    // One extra instrumented boot: where does the main-thread blocking (TBT) actually come from?
    let bootLead = ''
    {
      const b = await launchChrome({ profile: PROFILE, headless: process.env.PERF_HEADED !== '1' })
      try {
        const p = await Page.open(b)
        await p.addInitScript(initScript)
        await p.clearCache(true)
        if (CPU > 1) await p.throttle(CPU)
        let trace: Awaited<ReturnType<typeof traced>> | undefined
        let prof: Awaited<ReturnType<typeof profiled>> | undefined
        // Sign in (and clear first-run modals) OUTSIDE the traced window: otherwise the trace spans the
        // auth wall + sign-in + reload and inflates style/layout time with work no returning user pays.
        await loadApp(p, { profile: !!PROFILE })
        await sleep(1500)
        trace = await traced(p, async () => {
          prof = await profiled(p, async () => {
            await p.goto(BASE_URL + '/')
            await p.waitFor(`!!document.querySelector('header.chrome-header')`, 120_000, 'header on traced reload').catch(() => {})
            await sleep(2500)
          }, 8)
        })
        const own = prof?.byOwner.filter(h => h.where !== '(no app frame)').slice(0, 3)
        const files = prof?.byFile.filter(h => !h.where.includes('(native/idle)')).slice(0, 3)
        bootLead = `boot trace: ${trace.slices.slice(0, 4).map(t => `${t.name} ${t.ms}ms`).join(', ')}` +
          (files?.length ? ` · script by file: ${files.map(h => `${h.where} ${h.pct}%`).join('; ')}` : '') +
          (own?.length ? ` · app code: ${own.map(h => `${h.where} ${h.pct}%`).join('; ')}` : '')
        raw.bootProfile = { trace, prof }
      } finally {
        await b.close()
      }
    }
    // The worst layout shifts of the last run, by node, so a bad CLS names what moved.
    let shiftLead = ''
    try {
      const worst = JSON.parse(String((runs[runs.length - 1] as Record<string, unknown>).shifts ?? '[]')) as { at: number, value: number, sources: { node: string, from: number[] | null, to: number[] | null }[] }[]
      shiftLead = worst.slice(0, 3).map(w => `${w.value} @${w.at}ms: ${w.sources.map(x => `${x.node} ${JSON.stringify(x.from)}→${JSON.stringify(x.to)}`).join(' | ')}`).join(' ‖ ')
      raw.layoutShifts = worst
    } catch { /* no shift data */ }
    const med = (k: string) => median(runs.map(r => r[k] ?? 0))
    raw.coldLoad = { runs, bootTrace }
    const s = `cold load (${auth}, median of ${RUNS})`
    add(
      finding(s, 'fcp', med('fcp')),
      finding(s, 'lcp', med('lcp'), 'SPA shell: LCP ≈ time to boot the JS bundle'),
      finding(s, 'cls', med('cls'), shiftLead || undefined),
      finding(s, 'tbt', med('tbt'), bootLead || 'main-thread blocking while the bundle boots/hydrates'),
      finding(s, 'appReady', med('usableAt'), `splash gone (header at ${round(med('headerAt'))}ms). ` + (bootTrace ?? 'no [nexow] boot line captured (local-first/bypass boot, or the wall)')),
      finding(s, 'domNodes', med('nodes')),
      finding(s, 'heapMb', med('heapMb'))
    )
    expect(runs.length).toBe(RUNS)
  }, 600_000)

  // ---------------------------------------------------------------------------------------
  it('workspace: reaches a usable canvas', async () => {
    const r = loaded
    if (auth === 'wall') return
    // Every box should end up with a sandbox frame; time how long that takes after the header.
    const t0 = Date.now()
    const counts0 = await widgetCounts(page)
    if (counts0.boxes === 0) {
      // Fresh local-first stack (dev bypass) starts with an empty screen: nothing to wait for.
      raw.workspace = { counts0, headerAt: r.headerAt }
      add(finding(`workspace (${auth}, empty)`, 'workspaceReady', r.headerAt ?? 0, 'header only — no widgets on the starting screen'))
      return
    }
    // Only boxes actually in the viewport count: the app deliberately parks off-screen screens and
    // boxes (live budget), so waiting for EVERY frame measures a timeout, not a paint.
    const VISIBLE = `[...document.querySelectorAll(${JSON.stringify(inScope('[data-widget-id]'))})].filter(b => { const r = b.getBoundingClientRect(); return r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth })`
    await page.waitFor(`(() => { const v = ${VISIBLE}; return v.length > 0 && v.every(b => b.querySelector('iframe')) })()`, 30_000, 'every visible widget box has a mounted frame').catch(() => {})
    const painted = Date.now() - t0
    const counts = await widgetCounts(page)
    raw.workspace = { counts0, counts, paintedAfterHeaderMs: painted, headerAt: r.headerAt }
    add(finding(`workspace (${auth})`, 'workspaceReady', (r.headerAt ?? 0) + painted,
      `${counts.frames}/${counts.boxes} widget frames mounted; header at ${round(r.headerAt ?? 0)}ms`))
    // Uncaught page exceptions are reported, not asserted: under load a dev server throws
    // transient HMR/fetch errors that say nothing about performance.
    const errs = page.consoleErrors.filter(e => !/ResizeObserver/.test(e))
    raw.pageExceptions = errs
    if (errs.length) console.warn(`[perf] ${errs.length} uncaught page exception(s) during load, first: ${errs[0]}`)
  }, 300_000)

  // ---------------------------------------------------------------------------------------
  it('panels: open and close every panel', async () => {
    if (auth === 'wall') return
    const ids = await page.eval<string[]>(`[...document.querySelectorAll('[data-panel-toggle]')].map(e => e.dataset.panelToggle).filter(id => id !== 'panels')`)
    raw.panelIds = ids
    for (const id of ids) {
      const opens: Gesture[] = [], closes: Gesture[] = []
      for (let i = 0; i < 3; i++) {
        await settlePanels(page)
        opens.push(await measure(page, `open ${id}`, () => togglePanel(page, id, true), 500))
        await settlePanels(page)
        closes.push(await measure(page, `close ${id}`, () => togglePanel(page, id, false), 500))
      }
      // Worst of three: one slow open is the one a user remembers.
      const worstOf = (gs: Gesture[]) => gs.reduce((a, b) => (b.worstEventMs + b.longTaskMs > a.worstEventMs + a.longTaskMs ? b : a))
      const o = worstOf(opens), c = worstOf(closes)
      // A slow open gets a second, instrumented pass so the report says WHERE (our code, or the
      // browser's own style/layout/paint work) instead of just "slow".
      let lead: string | undefined
      if (o.longTaskMs > 100 || o.droppedPct > 40 || o.worstEventMs > BUDGETS.panelToggle.good) {
        let prof: Awaited<ReturnType<typeof profiled>> | undefined
        await settlePanels(page)
        const trace = await traced(page, async () => {
          prof = await profiled(page, async () => { await togglePanel(page, id, true); await sleep(600) })
        })
        await settlePanels(page)
        await togglePanel(page, id, false)
        const own = prof?.byOwner.filter(h => h.where !== '(no app frame)').slice(0, 3)
        lead = `browser: ${trace.slices.slice(0, 3).map(t => `${t.name} ${t.ms}ms`).join(', ')}` +
          (own?.length ? ` · app code: ${own.map(h => `${h.where} ${h.pct}%`).join('; ')}` : '')
        raw[`panel:${id}:lead`] = { trace, prof }
      }
      raw[`panel:${id}`] = { opens, closes }
      add(
        finding(`panel "${id}" open`, 'panelToggle', o.worstEventMs, `script ${o.scriptMs}ms · layout ${o.layoutMs}ms · +${o.nodesDelta} nodes`),
        finding(`panel "${id}" open`, 'longTaskMs', o.longTaskMs, lead),
        finding(`panel "${id}" open`, 'droppedPct', o.droppedPct, lead),
        finding(`panel "${id}" close`, 'panelToggle', c.worstEventMs, `script ${c.scriptMs}ms · layout ${c.layoutMs}ms · ${c.nodesDelta} nodes`),
        finding(`panel "${id}" close`, 'longTaskMs', c.longTaskMs)
      )
    }
  }, 900_000)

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
        await settlePanels(page); await togglePanel(page, id, true); await sleep(220)
        await settlePanels(page); await togglePanel(page, id, false); await sleep(220)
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
    const hdr = await rectOf(page, inScope('[data-widget-id] .widget-hdr'))
    if (!hdr) { console.warn('[perf] no widget on the active screen — canvas gestures skipped'); return }
    const x = hdr.x + Math.min(60, hdr.w / 3), y = hdr.y + hdr.h / 2
    const drags: Gesture[] = []
    for (let i = 0; i < 3; i++) {
      drags.push(await measure(page, 'drag', () => drag(page, x, y, x + 260, y + 140), 600))
      const back = await rectOf(page, inScope('[data-widget-id] .widget-hdr'))
      if (back) drags.push(await measure(page, 'drag back', () => drag(page, back.x + Math.min(60, back.w / 3), back.y + back.h / 2, x, y), 600))
    }
    raw.drag = drags
    const w = drags.reduce((a, b) => (b.frameP95 > a.frameP95 ? b : a))
    const counts = await widgetCounts(page)
    add(...gestureFindings(`drag a widget (${counts.boxes} on screen)`, w, {
      frame: `worst of ${drags.length}: script ${w.scriptMs}ms · layout ${w.layoutMs}ms (${w.layouts}×) · style ${w.styleMs}ms (${w.styleRecalcs}×) — a drag should not relayout every frame`
    }))

    // Resize from the bottom-right corner grip.
    const box = await rectOf(page, inScope('[data-widget-id]'))
    if (box) {
      const gx = box.x + box.w, gy = box.y + box.h
      const rs = await measure(page, 'resize', () => drag(page, gx, gy, gx + 140, gy + 90), 600)
      raw.resize = rs
      add(...gestureFindings(`resize a widget (${counts.boxes} on screen)`, rs))
    }
  }, 300_000)

  it('canvas: zoom with the wheel', async () => {
    if (auth === 'wall') return
    const cv = await rectOf(page, inScope('').trim() ? '[data-perf-active]' : '[data-nexow-dashboard-canvas]')
    if (!cv) return
    const cx = cv.x + cv.w / 2, cy = cv.y + cv.h / 2
    let prof: Awaited<ReturnType<typeof profiled>> | null = null
    const g = await measure(page, 'zoom', async () => {
      prof = await profiled(page, async () => {
        for (let i = 0; i < 12; i++) {
          await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: i < 6 ? -120 : 120, modifiers: 2 })
          await sleep(30)
        }
      })
    }, 500)
    const top = prof as Awaited<ReturnType<typeof profiled>> | null
    raw.zoom = { g, prof }
    add(...gestureFindings('zoom the canvas (ctrl+wheel)', g, {
      frame: `script ${g.scriptMs}ms · layout ${g.layoutMs}ms (${g.layouts}×) · style ${g.styleMs}ms (${g.styleRecalcs}×) — zoom should be one transform, not a restyle of the whole tree` +
        (top?.byFunction[0] ? ` · hottest JS: ${top.byFunction[0].where}` : '')
    }))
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
      await detectScope(page)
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
    // Two idle states. Right after input the app still runs its decorations (beam, glows); after
    // ~8s without input it parks them (`data-nexow-idle` on <html>). Users sit in both, so report both.
    await sleep(1000)
    const unparked = await measure(page, 'idle (decorations running)', () => sleep(2500), 0)
    const unparkedBusy = (unparked.taskMs / unparked.wallMs) * 100
    const parked = await page.waitFor(`document.documentElement.hasAttribute('data-nexow-idle')`, 15_000, 'idle parking').then(() => true, () => false)
    await sleep(500)
    add(finding('idle workspace, decorations running', 'idleCpuPct', unparkedBusy, 'right after input: beam/glows/ambient scenes still animating'))
    raw.idleParked = parked
    // The headline idle number comes from a PLAIN window: the profiler/trace windows below perturb
    // the CDP task counters (a negative busy % was observed when profiling ran inside the window).
    const plain = await measure(page, 'idle parked (plain)', () => sleep(3000), 0)
    const census = await animationCensus(page)
    let prof: Awaited<ReturnType<typeof profiled>> | null = null
    const g = await measure(page, 'idle 5s', async () => { prof = await profiled(page, () => sleep(5000)) }, 0)
    // Ablation: which of the running animations is actually paid for in main-thread time?
    const ablation = await animationCost(page, census.byName.map(a => a.name))
    const trace = await traced(page, () => sleep(3000))
    raw.idle = { g, census, prof, ablation, trace }
    const busy = Math.max(0, (plain.taskMs / plain.wallMs) * 100)
    const top = prof as Awaited<ReturnType<typeof profiled>> | null
    add(
      finding(parked ? 'idle workspace (5s, parked)' : 'idle workspace (5s, NOT parked)', 'idleCpuPct', busy,
        `script ${g.scriptMs}ms · layout ${g.layoutMs}ms · style ${g.styleMs}ms · ${census.running} animations running (${census.infinite} infinite: ${census.byName.slice(0, 3).map(a => `${a.name}×${a.count}`).join(', ')}) · MAIN-THREAD animations (non-compositor props): ${census.mainThread.map(a => `${a.name}×${a.count}[${a.props.join('/')}] on ${a.sample}`).join('; ') || 'none'}` +
        ` · main thread (3s trace, self time): ${trace.slices.slice(0, 4).map(t => `${t.name} ${t.ms}ms`).join(', ')}` + ((ablation.costs[0]?.savedPct ?? 0) > 3 ? ` · PAUSING ${ablation.costs.filter(c => c.savedPct > 3).map(c => `${c.name}×${c.count} saves ${c.savedPct}%`).join(', ')}` : '') +
        (top?.byOwner.find(h => h.where !== '(no app frame)') ? ` · hottest app code: ${top.byOwner.find(h => h.where !== '(no app frame)')!.where} ${top.byOwner.find(h => h.where !== '(no app frame)')!.pct}%` : '')),
      finding('idle workspace (5s)', 'droppedPct', g.droppedPct)
    )
    const m = await page.metrics()
    const hostNodes = await page.eval<number>(`document.getElementsByTagName('*').length`)
    add(
      // CDP `Nodes` is renderer-wide: it counts every sandbox document (one per widget frame). The
      // app's own DOM is what the host can reduce, so grade that and report the total as context.
      finding('idle workspace (5s)', 'domNodes', hostNodes, `host document ${hostNodes} nodes; renderer-wide ${m.Nodes} incl. ${(m.Documents ?? 0)} documents (widget sandboxes)`),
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
      await sleep(300)
      await detectScope(page)
      await page.waitFor(`document.querySelectorAll(${JSON.stringify(inScope('[data-widget-id] iframe'))}).length >= ${n}`, 120_000, `${n} widget frames`).catch(() => {})
      const mountMs = Date.now() - t0
      await sleep(1500)
      const hdr = await rectOf(page, inScope('[data-widget-id] .widget-hdr'))
      let dragP95 = 0, dragDropped = 0
      if (hdr) {
        const x = hdr.x + Math.min(40, hdr.w / 3), y = hdr.y + hdr.h / 2
        const g = await measure(page, `drag @${n}`, () => drag(page, x, y, x + 200, y + 120), 500)
        dragP95 = g.frameP95; dragDropped = g.droppedPct
      }
      let prof: Awaited<ReturnType<typeof profiled>> | null = null
      const idle = await measure(page, `idle @${n}`, async () => { prof = await profiled(page, () => sleep(3000)) }, 0)
      const census = await animationCensus(page)
      const trace = await traced(page, () => sleep(3000))
      const hot = (prof as Awaited<ReturnType<typeof profiled>> | null)?.byOwner.filter(h => h.where !== '(no app frame)').slice(0, 3)
      const m = await page.metrics()
      const row = { n, mountMs, heapMb: round(m.JSHeapUsedSize! / 1048576), nodes: m.Nodes!, dragP95, dragDropped, idleCpu: round((idle.taskMs / idle.wallMs) * 100, 1) }
      curve.push({ ...row, trace } as typeof row)
      const s = `scaling @ ${n} widgets`
      add(
        finding(s, 'workspaceReady', mountMs, 'seed → every widget frame mounted'),
        finding(s, 'frameP95', dragP95, `drag with ${n} widgets on the canvas`),
        finding(s, 'idleCpuPct', row.idleCpu,
          `${census.running} animations · main thread (3s trace): ${trace.slices.slice(0, 4).map(t => `${t.name} ${t.ms}ms`).join(', ')} · hottest app code: ${hot?.map(h => `${h.where} ${h.pct}%`).join('; ') || 'n/a'}`),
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

  // A cold WORKSPACE switch: the first visit to a pane whose screens were never mounted. On a fresh
  // account that is the Examples workspace (a pack of starter widgets), so this is also the only
  // scenario that mounts many real widget headers + sandboxes in production.
  it('workspaces: cold switch to a populated workspace', async () => {
    if (auth === 'wall') return
    const n = await page.eval<number>(`document.querySelectorAll('.chrome-tab-rail').length`)
    if (n < 2) { console.warn('[perf] fewer than 2 workspaces — cold workspace switch skipped'); return }
    // The starter pack lives in the workspace named "Examples" (rail squares carry aria-label = the
    // workspace name; the index varies by account). Fall back to the first INACTIVE square.
    // `idx` -2 = Examples is already the ACTIVE workspace (e.g. a seeded account): nothing to switch,
    // go straight to the cold screen mounts inside it.
    const idx = await page.eval<number>(`(() => { const r = [...document.querySelectorAll('.chrome-tab-rail')]; const exAll = r.findIndex(e => /examples/i.test(e.getAttribute('aria-label') || '')); if (exAll >= 0 && r[exAll].classList.contains('chrome-tab-rail--active')) return -2; const ex = r.findIndex(e => /examples/i.test(e.getAttribute('aria-label') || '') && !e.classList.contains('chrome-tab-rail--active')); return ex >= 0 ? ex : r.findIndex(e => !e.classList.contains('chrome-tab-rail--active')) })()`)
    const r = idx >= 0 ? await rectOf(page, '.chrome-tab-rail', idx) : null
    if (idx >= 0 && !r) return
    const t0 = Date.now()
    // Off-screen canvases open EMPTY by design and fill in idle slices; becoming active promotes the
    // first batch at once. So count boxes AFTER the click settles, not at the click.
    const g = r
      ? await measure(page, 'cold workspace switch', () => page.click(r.x + r.w / 2, r.y + r.h / 2), 400)
      : await measure(page, 'no workspace switch (Examples already active)', async () => {}, 0)
    await detectScope(page)
    let sel = inScope('[data-widget-id]')
    // The workspace's ACTIVE screen can be an empty/welcome one (it is, for the starter pack on a
    // fresh account). Walk its screen tabs until one holds widgets, and measure THAT cold screen
    // switch too: it is the first mount of real widget headers + sandboxes in the session.
    let screenSwitch: Gesture | null = null
    {
      // The first Examples screen ("Live world") is empty by design and the early tabs are LIVE at
      // boot (inside the 24-widget budget), so a COLD mount needs a screen outside the budget: the
      // LAST tab. Walk from the end until one holds widgets.
      const tabs = await page.eval<number>(`document.querySelectorAll('.chrome-tab-screen').length`)
      for (let i = tabs - 1; i >= 1; i--) {
        const tr = await rectOf(page, '.chrome-tab-screen', i)
        if (!tr) continue
        const gs = await measure(page, `cold screen ${i}`, () => page.click(tr.x + tr.w / 2, tr.y + tr.h / 2), 400)
        await detectScope(page)
        sel = inScope('[data-widget-id]')
        if ((await widgetCounts(page)).boxes > 0) { screenSwitch = gs; break }
      }
    }
    const shown = await page.waitFor(`[...document.querySelectorAll(${JSON.stringify(sel)})].some(b => b.querySelector('iframe'))`, 30_000, 'a widget frame in the new workspace').then(() => Date.now() - t0, () => null)
    const counts = await widgetCounts(page)
    raw.workspaceSwitch = { g, screenSwitch, shownMs: shown, counts }
    if (counts.boxes === 0) {
      // Grading a switch into an EMPTY canvas as GOOD would be a false green: either the target
      // workspace has no widgets or the visible-canvas detection picked the wrong pane.
      console.warn('[perf] cold workspace switch landed on a canvas with 0 widget boxes — inconclusive, not graded')
      return
    }
    const s = `cold workspace switch (${counts.boxes} boxes)`
    if (screenSwitch) {
      add(
        finding(`cold screen into ${counts.boxes} widgets`, 'screenSwitch', screenSwitch.worstEventMs + screenSwitch.longTaskMs, `script ${screenSwitch.scriptMs}ms · layout ${screenSwitch.layoutMs}ms · style ${screenSwitch.styleMs}ms · +${screenSwitch.nodesDelta} nodes; first widget frame ${shown ?? 'never'}ms after the workspace click; ${counts.frames}/${counts.boxes} frames`),
        finding(`cold screen into ${counts.boxes} widgets`, 'droppedPct', screenSwitch.droppedPct),
        finding(`cold screen into ${counts.boxes} widgets`, 'longTaskMs', screenSwitch.longTaskMs)
      )
    }
    add(
      finding(s, 'screenSwitch', g.worstEventMs + g.longTaskMs, `script ${g.scriptMs}ms · layout ${g.layoutMs}ms · style ${g.styleMs}ms · +${g.nodesDelta} nodes; first widget frame ${shown ?? 'never'}ms after the click; ${counts.frames}/${counts.boxes} frames`),
      finding(s, 'droppedPct', g.droppedPct),
      finding(s, 'longTaskMs', g.longTaskMs, g.longTasks ? `${g.longTasks} long task(s)` : undefined)
    )
  }, 120_000)

  it('sanity: budgets are sorted', () => {
    for (const b of Object.values(BUDGETS)) expect(b.good).toBeLessThanOrEqual(b.poor)
  })
})
