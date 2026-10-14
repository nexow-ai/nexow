// @vitest-environment node
//
// app/perf/rum.ts — the browser half of the anonymous performance sample. The properties that
// matter: nothing is sent unless EVERY gate allows it, a sample is sent at most once, buckets
// are coarse, and whatever the client builds is accepted by the server's allow-list (so the two
// halves cannot drift apart unnoticed).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  ClsTracker, SEND_AFTER_BOOT_MS, buildSample, classifyBoot, coresBucket, createRumSession, deviceClass,
  inpFromInteractions, mayCollect, memoryBucket, networkBucket, startCollector, stepKey,
  type RumEnv, type RumGate, type RumPayload
} from '~/perf/rum'
import { parseRumSample } from '~~/server/utils/rumSample'
import type { BootSummary } from '~/sync/bootTrace'

const boot = (hydrateDetail?: string): BootSummary => ({
  totalMs: 4321.4,
  bytes: 0,
  steps: [
    { label: 'migrate', ms: 10 },
    { label: 'hydrate', ms: 1800.2, ...(hydrateDetail ? { detail: hydrateDetail } : {}) },
    { label: 'layout', ms: 150 },
    { label: 'posters', ms: 40 },
    { label: 'mount', ms: 900 },
    { label: 'widgets 12/12', ms: 1300 }
  ]
})
const env: RumEnv = { cores: 12, memoryGb: 8, effectiveType: '4g', coarsePointer: false, viewportWidth: 1440 }

describe('mayCollect', () => {
  const open: RumGate = { consent: true, privacyMode: false, enabled: true, doNotTrack: false, globalPrivacyControl: false }

  it('allows a sample only when every condition holds', () => {
    expect(mayCollect(open)).toBe(true)
  })

  it.each([
    ['the cookie notice was not accepted', { consent: false }],
    ['the account is in privacy mode', { privacyMode: true }],
    ['the setting is off', { enabled: false }],
    ['Do Not Track is set', { doNotTrack: true }],
    ['Global Privacy Control is set', { globalPrivacyControl: true }]
  ])('refuses when %s', (_why, over) => {
    expect(mayCollect({ ...open, ...over })).toBe(false)
  })
})

describe('buckets', () => {
  it.each([[undefined, 'unknown'], [0, 'unknown'], [1, '1-2'], [2, '1-2'], [3, '3-4'], [4, '3-4'], [5, '5-8'], [8, '5-8'], [9, '9+'], [64, '9+'], [Number.NaN, 'unknown']])(
    'cores %s -> %s', (n, want) => expect(coresBucket(n as number | undefined)).toBe(want)
  )
  it.each([[undefined, 'unknown'], [0.5, '<=2'], [2, '<=2'], [4, '4'], [8, '8+'], [-1, 'unknown']])(
    'memory %s -> %s', (n, want) => expect(memoryBucket(n as number | undefined)).toBe(want)
  )
  it.each([['4g', '4g'], ['3g', '3g'], ['slow-2g', 'slow-2g'], ['wifi', 'unknown'], [undefined, 'unknown']])(
    'network %s -> %s', (t, want) => expect(networkBucket(t as string | undefined)).toBe(want)
  )
  it('classes a device from pointer type and width', () => {
    expect(deviceClass(false, 390)).toBe('desktop') // a narrow desktop window is still a desktop
    expect(deviceClass(true, 390)).toBe('phone')
    expect(deviceClass(true, 820)).toBe('tablet')
  })
})

describe('boot classification', () => {
  it('maps trace labels to step keys, including the widget step with its counter', () => {
    expect(stepKey('widgets 12/12')).toBe('widgets')
    expect(stepKey('hydrate')).toBe('hydrate')
    expect(stepKey('something-else')).toBeNull()
  })

  it.each([
    ['3184 docs', 'cold'],
    ['3184 docs, snapshot + 12 changed', 'snapshot'],
    ['900 docs, offline snapshot', 'offline']
  ])('hydrate detail "%s" -> %s', (detail, want) => {
    expect(classifyBoot(boot(detail))).toBe(want)
  })

  it('is unknown when there was no hydrate step at all', () => {
    expect(classifyBoot({ totalMs: 1, bytes: 0, steps: [{ label: 'mount', ms: 1 }] })).toBe('unknown')
  })
})

describe('buildSample', () => {
  const vitals = { lcpMs: 2100.7, cls: 0.045, inpMs: 180.2 }
  const sample = () => buildSample({ boot: boot('x, snapshot + 3 changed'), vitals, longTasks: { count: 7, totalMs: 640.4 }, env, build: '0.35.1' })

  it('rounds timings and puts the boot steps under their keys', () => {
    const s = sample()
    expect(s).toMatchObject({ v: 1, build: '0.35.1', device: 'desktop', cores: '9+', mem: '8+', net: '4g', boot: 'snapshot', bootMs: 4321, lcp: 2101, cls: 0.045, inp: 180, longTasks: 7, longTaskMs: 640 })
    expect(s.steps).toEqual({ migrate: 10, hydrate: 1800, layout: 150, posters: 40, mount: 900, widgets: 1300 })
  })

  it('carries nothing identifying: the keys are exactly the allow-listed ones', () => {
    expect(Object.keys(sample()).sort()).toEqual(
      ['boot', 'bootMs', 'build', 'cls', 'cores', 'device', 'inp', 'lcp', 'longTaskMs', 'longTasks', 'mem', 'net', 'steps', 'v']
    )
  })

  it('is ACCEPTED by the server allow-list (the two halves agree)', () => {
    const parsed = parseRumSample(JSON.parse(JSON.stringify(sample())))
    expect(parsed.ok).toBe(true)
  })

  it('stays acceptable for the awkward device cases (unknown everything, null vitals)', () => {
    const s = buildSample({
      boot: { totalMs: 900, bytes: 0, steps: [{ label: 'mount', ms: 900 }] },
      vitals: { lcpMs: null, cls: null, inpMs: null },
      longTasks: { count: 0, totalMs: 0 },
      env: { coarsePointer: true, viewportWidth: 390 },
      build: '1.0.0'
    })
    expect(s).toMatchObject({ device: 'phone', cores: 'unknown', mem: 'unknown', net: 'unknown', boot: 'unknown', lcp: null, inp: null, cls: null })
    expect(parseRumSample(s).ok).toBe(true)
  })
})

describe('ClsTracker', () => {
  it('sums shifts within a session window and reports the worst window', () => {
    const c = new ClsTracker()
    c.add(0.1, 1000, false)
    c.add(0.05, 1500, false) // same window (<1 s apart): 0.15
    c.add(0.2, 5000, false) // a new window: 0.2 is the worst
    expect(c.value()).toBe(0.2)
  })

  it('ignores shifts that followed user input', () => {
    const c = new ClsTracker()
    c.add(0.5, 1000, true)
    expect(c.value()).toBe(0)
  })

  it('closes a window after 5 seconds even if shifts keep coming', () => {
    const c = new ClsTracker()
    for (let t = 0; t <= 6000; t += 900) c.add(0.01, t, false)
    expect(c.value()).toBeLessThan(0.07) // not all 8 shifts (0.08) in one window
  })
})

describe('inpFromInteractions', () => {
  it('is the worst interaction until there have been 50', () => {
    expect(inpFromInteractions([300, 200, 100], 3)).toBe(300)
  })
  it('ignores one outlier per 50 interactions', () => {
    expect(inpFromInteractions([900, 300, 200], 50)).toBe(300)
    expect(inpFromInteractions([900, 300, 200], 100)).toBe(200)
  })
  it('is null with no interactions', () => {
    expect(inpFromInteractions([], 0)).toBeNull()
  })
})

describe('createRumSession', () => {
  const collector = () => ({ vitals: () => ({ lcpMs: 2000, cls: 0, inpMs: null }), longTasks: () => ({ count: 1, totalMs: 80 }), stop: vi.fn() })
  let post: ReturnType<typeof vi.fn<(payload: RumPayload) => void>>
  let allowed: boolean

  beforeEach(() => { vi.useFakeTimers(); post = vi.fn<(payload: RumPayload) => void>(); allowed = true })
  afterEach(() => { vi.useRealTimers() })

  const make = (c = collector()) => ({ c, session: createRumSession({ allowed: () => allowed, collector: c, env: () => env, build: '0.35.1', post }) })

  it('sends nothing before a boot has been reported (public pages and the auth wall never boot)', () => {
    const { session } = make()
    session.flush()
    expect(post).not.toHaveBeenCalled()
  })

  it('sends ONE sample on flush after the boot, and stops observing', () => {
    const { c, session } = make()
    session.onBoot(boot())
    session.flush()
    session.flush()
    expect(post).toHaveBeenCalledTimes(1)
    expect(c.stop).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0]![0]).toMatchObject({ v: 1, bootMs: 4321, lcp: 2000, longTasks: 1 })
  })

  it('does not send while a gate refuses, but still can once it opens before the tab closes', () => {
    const { session } = make()
    session.onBoot(boot())
    allowed = false
    session.flush()
    expect(post).not.toHaveBeenCalled()
    allowed = true // consent given mid-session
    session.flush()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('sends on its own after the fallback delay when the tab is never hidden', () => {
    const { session } = make()
    session.onBoot(boot())
    vi.advanceTimersByTime(SEND_AFTER_BOOT_MS - 1)
    expect(post).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('does not send twice when the fallback fires after a flush', () => {
    const { session } = make()
    session.onBoot(boot())
    session.flush()
    vi.advanceTimersByTime(SEND_AFTER_BOOT_MS * 2)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('never throws into the app when posting fails', () => {
    post.mockImplementation(() => { throw new Error('beacon queue full') })
    const { session } = make()
    session.onBoot(boot())
    expect(() => session.flush()).not.toThrow()
  })
})

describe('startCollector', () => {
  const g = globalThis as Record<string, unknown>
  let saved: unknown
  beforeEach(() => { saved = g.PerformanceObserver })
  afterEach(() => { g.PerformanceObserver = saved })

  /** A PerformanceObserver that replays canned entries per type, as `buffered: true` would. */
  function fakeObserver(entries: Record<string, unknown[]>, supported = Object.keys(entries)) {
    class FakePO {
      static supportedEntryTypes = supported
      constructor(private cb: (l: { getEntries: () => unknown[] }) => void) {}
      observe(o: { type: string }) { this.cb({ getEntries: () => entries[o.type] ?? [] }) }
      disconnect() {}
    }
    g.PerformanceObserver = FakePO
  }

  it('reports null vitals and zero long tasks in a browser with no observers', () => {
    g.PerformanceObserver = undefined
    const c = startCollector()
    expect(c.vitals()).toEqual({ lcpMs: null, cls: null, inpMs: null })
    expect(c.longTasks()).toEqual({ count: 0, totalMs: 0 })
  })

  it('reads LCP, CLS, INP and long tasks from what the browser buffered', () => {
    fakeObserver({
      'largest-contentful-paint': [{ startTime: 900 }, { startTime: 2100 }],
      'layout-shift': [{ value: 0.1, startTime: 1000, hadRecentInput: false }, { value: 0.9, startTime: 1200, hadRecentInput: true }],
      event: [{ interactionId: 1, duration: 120 }, { interactionId: 1, duration: 200 }, { interactionId: 2, duration: 90 }, { duration: 500 }],
      longtask: [{ duration: 70 }, { duration: 130 }]
    })
    const c = startCollector()
    expect(c.vitals()).toEqual({ lcpMs: 2100, cls: 0.1, inpMs: 200 })
    expect(c.longTasks()).toEqual({ count: 2, totalMs: 200 })
  })

  it('reports CLS as null (not 0) when the browser has no layout-shift observer', () => {
    fakeObserver({ 'largest-contentful-paint': [{ startTime: 500 }] }, ['largest-contentful-paint'])
    expect(startCollector().vitals().cls).toBeNull()
  })
})
