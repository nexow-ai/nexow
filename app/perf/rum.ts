// Anonymous performance samples: collect once per session, send once when the tab is hidden.
//
// What is sent, and what is never sent, is defined on the server side by the allow-list in
// server/utils/rumSample.ts and described for users in docs/performance-telemetry.md. In short:
// boot timings, Core Web Vitals, long-task totals, and device BUCKETS — no account id, no URL,
// no user agent, no content. This file is the browser half: the observers that measure, the
// bucketing that turns a device into "5-8 cores / 4 GB", and the gate that decides whether a
// sample may leave at all.

import type { BootSummary } from '~/sync/bootTrace'

export const RUM_ENDPOINT = '/api/rum'
export const RUM_VERSION = 1

// ---- the gate -----------------------------------------------------------------------

export interface RumGate {
  /** The visitor accepted the first-run cookie notice. */
  consent: boolean
  /** Privacy mode (storage_mode = 'local'): the account opted out of data leaving the browser. */
  privacyMode: boolean
  /** The Settings → General switch (replicated per account), on by default. */
  enabled: boolean
  /** `navigator.doNotTrack === '1'`. */
  doNotTrack: boolean
  /** `navigator.globalPrivacyControl === true`. */
  globalPrivacyControl: boolean
}

/** All of these must hold. Each one is an independent reason to send nothing. */
export function mayCollect(g: RumGate): boolean {
  return g.consent && !g.privacyMode && g.enabled && !g.doNotTrack && !g.globalPrivacyControl
}

// ---- buckets ------------------------------------------------------------------------

export function coresBucket(cores: number | undefined): '1-2' | '3-4' | '5-8' | '9+' | 'unknown' {
  if (!cores || !Number.isFinite(cores) || cores < 1) return 'unknown'
  if (cores <= 2) return '1-2'
  if (cores <= 4) return '3-4'
  if (cores <= 8) return '5-8'
  return '9+'
}

/** `navigator.deviceMemory` is already coarse (0.25, 0.5, 1, 2, 4, 8, capped at 8). */
export function memoryBucket(gb: number | undefined): '<=2' | '4' | '8+' | 'unknown' {
  if (!gb || !Number.isFinite(gb) || gb <= 0) return 'unknown'
  if (gb <= 2) return '<=2'
  if (gb <= 4) return '4'
  return '8+'
}

export function networkBucket(effectiveType: string | undefined): 'slow-2g' | '2g' | '3g' | '4g' | 'unknown' {
  return effectiveType === 'slow-2g' || effectiveType === '2g' || effectiveType === '3g' || effectiveType === '4g'
    ? effectiveType
    : 'unknown'
}

/** A touch device under tablet width is a phone; any other touch device a tablet. */
export function deviceClass(coarsePointer: boolean, viewportWidth: number): 'phone' | 'tablet' | 'desktop' {
  if (!coarsePointer) return 'desktop'
  return viewportWidth < 768 ? 'phone' : 'tablet'
}

// ---- boot ---------------------------------------------------------------------------

type StepKey = 'migrate' | 'hydrate' | 'layout' | 'mount' | 'widgets' | 'posters'
const STEP_KEYS: readonly string[] = ['migrate', 'hydrate', 'layout', 'mount', 'widgets', 'posters']

/** The boot trace labels its widget step `widgets 12/12`; everything else is a bare word. */
export function stepKey(label: string): StepKey | null {
  const word = label.split(' ')[0] ?? ''
  return STEP_KEYS.includes(word) ? (word as StepKey) : null
}

/** How the boot got its data: from the device snapshot, from the cloud, or from neither (offline). */
export function classifyBoot(boot: BootSummary): 'cold' | 'snapshot' | 'offline' | 'unknown' {
  const hydrate = boot.steps.find((s) => s.label === 'hydrate')
  if (!hydrate) return 'unknown'
  const detail = hydrate.detail ?? ''
  if (/offline/i.test(detail)) return 'offline'
  if (/snapshot/i.test(detail)) return 'snapshot'
  return 'cold'
}

// ---- the sample ---------------------------------------------------------------------

export interface Vitals {
  lcpMs: number | null
  cls: number | null
  inpMs: number | null
}

export interface LongTasks {
  count: number
  totalMs: number
}

export interface RumEnv {
  cores?: number
  memoryGb?: number
  effectiveType?: string
  coarsePointer: boolean
  viewportWidth: number
}

export interface RumPayload {
  v: typeof RUM_VERSION
  build: string
  device: ReturnType<typeof deviceClass>
  cores: ReturnType<typeof coresBucket>
  mem: ReturnType<typeof memoryBucket>
  net: ReturnType<typeof networkBucket>
  boot: ReturnType<typeof classifyBoot>
  bootMs: number
  steps: Partial<Record<StepKey, number>>
  lcp: number | null
  cls: number | null
  inp: number | null
  longTasks: number
  longTaskMs: number
}

export function buildSample(input: { boot: BootSummary; vitals: Vitals; longTasks: LongTasks; env: RumEnv; build: string }): RumPayload {
  const steps: RumPayload['steps'] = {}
  for (const s of input.boot.steps) {
    const key = stepKey(s.label)
    if (key) steps[key] = Math.round((steps[key] ?? 0) + s.ms)
  }
  return {
    v: RUM_VERSION,
    build: input.build,
    device: deviceClass(input.env.coarsePointer, input.env.viewportWidth),
    cores: coresBucket(input.env.cores),
    mem: memoryBucket(input.env.memoryGb),
    net: networkBucket(input.env.effectiveType),
    boot: classifyBoot(input.boot),
    bootMs: Math.round(input.boot.totalMs),
    steps,
    lcp: input.vitals.lcpMs === null ? null : Math.round(input.vitals.lcpMs),
    cls: input.vitals.cls,
    inp: input.vitals.inpMs === null ? null : Math.round(input.vitals.inpMs),
    longTasks: input.longTasks.count,
    longTaskMs: Math.round(input.longTasks.totalMs)
  }
}

// ---- Core Web Vitals, without a dependency ------------------------------------------

/** INP: the worst interaction, ignoring one outlier per 50 interactions (the spec's rule), so it
 *  is the highest duration until the session has had 50 interactions. */
export function inpFromInteractions(durationsDesc: readonly number[], interactionCount: number): number | null {
  if (!durationsDesc.length) return null
  const skip = Math.min(Math.floor(interactionCount / 50), durationsDesc.length - 1)
  return durationsDesc[skip] ?? null
}

/** CLS: the worst "session window" of layout shifts — shifts less than 1 s apart, a window at
 *  most 5 s long — ignoring shifts that follow user input. */
export class ClsTracker {
  private windowValue = 0
  private windowStart = 0
  private lastShift = 0
  private worst = 0

  add(value: number, startTime: number, hadRecentInput: boolean): void {
    if (hadRecentInput) return
    if (this.windowValue && startTime - this.lastShift < 1000 && startTime - this.windowStart < 5000) {
      this.windowValue += value
    } else {
      this.windowValue = value
      this.windowStart = startTime
    }
    this.lastShift = startTime
    if (this.windowValue > this.worst) this.worst = this.windowValue
  }

  /** 0 when nothing shifted — a real answer, as long as the browser was watching (the collector
   *  reports null for browsers without the layout-shift observer). */
  value(): number {
    return Math.round(this.worst * 1000) / 1000
  }
}

// ---- the collector ------------------------------------------------------------------

export interface Collector {
  vitals(): Vitals
  longTasks(): LongTasks
  stop(): void
}

type Entry = PerformanceEntry & {
  hadRecentInput?: boolean
  value?: number
  interactionId?: number
  renderTime?: number
  loadTime?: number
}

/** Start the observers. Each is optional: a browser without one just reports null for that
 *  metric. Nothing here throws, and nothing runs unless the caller started it. */
export function startCollector(): Collector {
  let lcp: number | null = null
  const cls = new ClsTracker()
  const interactions = new Map<number, number>() // interactionId -> longest duration
  let interactionCount = 0
  let longCount = 0
  let longTotal = 0
  const observers: PerformanceObserver[] = []

  /** True when the observer is running. */
  const observe = (type: string, onEntries: (entries: Entry[]) => void, extra: Record<string, unknown> = {}): boolean => {
    try {
      if (typeof PerformanceObserver === 'undefined') return false
      if (PerformanceObserver.supportedEntryTypes && !PerformanceObserver.supportedEntryTypes.includes(type)) return false
      const po = new PerformanceObserver((list) => onEntries(list.getEntries() as Entry[]))
      po.observe({ type, buffered: true, ...extra } as PerformanceObserverInit)
      observers.push(po)
      return true
    } catch {
      return false // an observer the browser refuses is just a metric we do not have
    }
  }

  observe('largest-contentful-paint', (entries) => {
    const last = entries[entries.length - 1]
    if (last) lcp = last.startTime
  })
  const clsWatched = observe('layout-shift', (entries) => {
    for (const e of entries) cls.add(e.value ?? 0, e.startTime, !!e.hadRecentInput)
  })
  observe('event', (entries) => {
    for (const e of entries) {
      if (!e.interactionId) continue
      const prev = interactions.get(e.interactionId)
      if (prev === undefined) interactionCount += 1
      if (prev === undefined || e.duration > prev) interactions.set(e.interactionId, e.duration)
    }
  }, { durationThreshold: 40 })
  observe('longtask', (entries) => {
    for (const e of entries) {
      longCount += 1
      longTotal += e.duration
    }
  })

  return {
    vitals: () => ({
      lcpMs: lcp,
      cls: clsWatched ? cls.value() : null,
      inpMs: inpFromInteractions([...interactions.values()].sort((a, b) => b - a), interactionCount)
    }),
    longTasks: () => ({ count: longCount, totalMs: longTotal }),
    stop: () => { for (const o of observers) o.disconnect(); observers.length = 0 }
  }
}

// ---- the session: when a sample is sent ---------------------------------------------

/** If the tab is never hidden (a dashboard left open all day), send this long after the boot
 *  instead: the boot and the vitals up to then are the sample; later INP is not chased. */
export const SEND_AFTER_BOOT_MS = 120_000

export interface RumSessionDeps {
  /** `mayCollect` over the live consent / privacy mode / setting / DNT state, read at send time. */
  allowed: () => boolean
  collector: Pick<Collector, 'vitals' | 'longTasks' | 'stop'>
  env: () => RumEnv
  build: string
  post: (payload: RumPayload) => void
}

export interface RumSession {
  /** The boot finished and was reported. Starts the fallback timer; the sample waits for `flush`. */
  onBoot: (boot: BootSummary) => void
  /** The tab is going away (hidden / pagehide) or the fallback fired. Sends at most once. */
  flush: () => void
}

export function createRumSession(deps: RumSessionDeps): RumSession {
  let boot: BootSummary | null = null
  let sent = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const flush = () => {
    if (sent || !boot) return // nothing to say yet: public pages and the auth wall never boot
    // Asked every time, not once: consent can be given, and the setting changed, mid-session. A
    // refusal is not final — if the answer becomes yes before the tab closes, it is sent then.
    if (!deps.allowed()) return
    sent = true
    if (timer) { clearTimeout(timer); timer = null }
    deps.collector.stop()
    try {
      deps.post(buildSample({ boot, vitals: deps.collector.vitals(), longTasks: deps.collector.longTasks(), env: deps.env(), build: deps.build }))
    } catch { /* telemetry never throws into the app */ }
  }

  return {
    onBoot(summary) {
      if (boot) return
      boot = summary
      timer = setTimeout(flush, SEND_AFTER_BOOT_MS)
    },
    flush
  }
}
