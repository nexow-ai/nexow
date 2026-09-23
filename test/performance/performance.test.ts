// @vitest-environment node
//
// Local performance suite: hardware consumption during the run, UI/API timings
// against a running `bun dev` when one is there, optional Chrome vitals via
// the existing scripts/perf-audit.mjs. Always prints an evaluation.
//
//   bun run test:perf              # this file + PERF_UI=1 (browser vitals)
//   bunx vitest run test/performance
//
// Missing NUXT_SUPABASE_* keys must not crash the suite. SSR pages 500 without
// public Supabase env; `/`, `/share`, and `/api/health` still measure.

import { afterAll, describe, expect, it } from 'vitest'
import {
  BASE_URL,
  WANT_BROWSER,
  evaluate,
  formatReport,
  probeHttp,
  rate,
  runBrowserAudit,
  serverUp,
  snapshot,
  worst,
  writeReportJson,
  type BrowserVitals,
  type HttpProbe,
  type Snapshot
} from './harness'

const UI_PAGES: { path: string, marker: string | null, timeoutMs: number }[] = [
  { path: '/', marker: 'id="__nuxt"', timeoutMs: 5000 },
  { path: '/share', marker: 'id="__nuxt"', timeoutMs: 5000 },
  { path: '/docs', marker: 'Nexow docs', timeoutMs: 4000 },
  { path: '/docs/privacy', marker: 'Privacy policy', timeoutMs: 4000 },
  { path: '/docs/changelog', marker: 'Changelog', timeoutMs: 4000 },
  { path: '/community', marker: 'Community', timeoutMs: 4000 },
  { path: '/community/feed', marker: 'Community', timeoutMs: 4000 }
]

const API_PATHS = [
  '/api/health',
  '/api/public-profile/does-not-exist',
  '/api/public-post/does-not-exist',
  '/api/public-room/does-not-exist',
  '/api/public-screen/does-not-exist/x'
]

const state: {
  start: Snapshot
  end: Snapshot | null
  wall0: number
  serverWasUp: boolean
  pages: HttpProbe[]
  apis: HttpProbe[]
  browser: BrowserVitals | null
} = {
  start: snapshot(),
  end: null,
  wall0: Date.now(),
  serverWasUp: false,
  pages: [],
  apis: [],
  browser: null
}

describe('performance thresholds', () => {
  it('rates values against the documented budgets', () => {
    expect(rate(100, 'pageTtfbMs')).toBe('GOOD')
    expect(rate(500, 'pageTtfbMs')).toBe('NEEDS IMPROVEMENT')
    expect(rate(2000, 'pageTtfbMs')).toBe('BAD')
    expect(rate(null, 'pageTtfbMs')).toBe('n/a')
    expect(rate(80, 'serverCpuPct')).toBe('GOOD')
    expect(rate(200, 'serverCpuPct')).toBe('NEEDS IMPROVEMENT')
    expect(rate(400, 'serverCpuPct')).toBe('BAD')
    expect(worst(['GOOD', 'n/a'])).toBe('GOOD')
    expect(worst(['GOOD', 'NEEDS IMPROVEMENT'])).toBe('NEEDS IMPROVEMENT')
    expect(worst(['BAD', 'GOOD'])).toBe('BAD')
  })
})

describe('performance suite', () => {
  it('records a hardware baseline', () => {
    expect(state.start.rssMb).toBeGreaterThan(0)
    expect(state.start.heapMb).toBeGreaterThan(0)
    expect(state.start.totalMb).toBeGreaterThan(0)
  })

  it('measures UI page loads when the server is up', async () => {
    state.serverWasUp = await serverUp()
    if (!state.serverWasUp) {
      // Still a result: the evaluation explains how to get UI numbers.
      expect(state.pages).toEqual([])
      return
    }
    for (const page of UI_PAGES) {
      // Warm only the client-only shells — SSR docs 500 without public Supabase
      // env and a first compile can sit on the timeout.
      if (page.path === '/' || page.path === '/share') {
        await probeHttp(page.path, { timeoutMs: page.timeoutMs, marker: page.marker })
      }
      state.pages.push(await probeHttp(page.path, { timeoutMs: page.timeoutMs, marker: page.marker }))
    }
    const spa = state.pages.find((p) => p.path === '/')
    expect(spa?.status).toBeGreaterThan(0)
  }, 45_000)

  it('measures keyless API latency when the server is up', async () => {
    if (!state.serverWasUp) return
    await probeHttp('/api/health', { timeoutMs: 4000 })
    for (const path of API_PATHS) {
      state.apis.push(await probeHttp(path, { timeoutMs: 4000 }))
    }
    const health = state.apis.find((p) => p.path === '/api/health')
    expect(health?.status).toBe(200)
    // Latency is rated in the evaluation, not failed here — a cold Nitro compile
    // of /api/health can sit above the 600ms GOOD budget on first touch.
  })

  it('collects browser vitals when PERF_UI=1', async () => {
    if (!WANT_BROWSER) return
    if (!state.serverWasUp) {
      state.browser = {
        ttfb: null, fcp: null, lcp: null, cls: null, tbt: null,
        phase: null, wireKb: null, heapMb: null,
        error: `server down at ${BASE_URL}`
      }
      return
    }
    state.browser = await runBrowserAudit()
    expect(state.browser).toBeTruthy()
  }, 90_000)

  it('prints the performance evaluation', async () => {
    state.end = snapshot()
    const wallMs = Date.now() - state.wall0
    const evaluation = evaluate({
      start: state.start,
      end: state.end,
      wallMs,
      pages: state.pages,
      apis: state.apis,
      browser: state.browser,
      serverWasUp: state.serverWasUp
    })
    const text = formatReport({
      evaluation,
      start: state.start,
      end: state.end,
      wallMs,
      pages: state.pages,
      apis: state.apis,
      browser: state.browser,
      serverWasUp: state.serverWasUp
    })
    const file = await writeReportJson({
      at: state.end.at,
      baseUrl: BASE_URL,
      overall: evaluation.overall,
      evaluation,
      start: state.start,
      end: state.end,
      wallMs,
      pages: state.pages,
      apis: state.apis,
      browser: state.browser,
      serverWasUp: state.serverWasUp
    })
    // The evaluation MUST appear at the end of the test run.
    console.log(text)
    console.log(`  JSON → ${file}\n`)
    expect(evaluation.overall === 'GOOD' || evaluation.overall === 'NEEDS IMPROVEMENT' || evaluation.overall === 'BAD').toBe(true)
    expect(evaluation.categories).toHaveLength(5)
    expect(text).toContain('OVERALL')
    expect(text).toContain('THRESHOLDS')
  })
})

afterAll(() => {
  // If the last test was skipped/failed before printing, still emit something.
  if (!state.end) {
    state.end = snapshot()
    const wallMs = Date.now() - state.wall0
    const evaluation = evaluate({
      start: state.start,
      end: state.end,
      wallMs,
      pages: state.pages,
      apis: state.apis,
      browser: state.browser,
      serverWasUp: state.serverWasUp
    })
    console.log(formatReport({
      evaluation,
      start: state.start,
      end: state.end,
      wallMs,
      pages: state.pages,
      apis: state.apis,
      browser: state.browser,
      serverWasUp: state.serverWasUp
    }))
  }
})
