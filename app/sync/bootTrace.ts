// A one-line breakdown of where a cloud boot's time actually went.
//
// "The app takes ages to load" is unanswerable from the outside: the splash covers
// a chain of round trips (profile → legacy probe → paged doc pull → layout row) plus
// however long the workspace takes to mount, and which of those dominates depends
// entirely on how much the account holds. This prints the split once per boot, at
// info level, so the answer is a glance at the console instead of a bisect:
//
//   [nexow] boot 3.4s (6.1 MB downloaded) — migrate 220ms ·
//           hydrate 2100ms (3184 docs) · layout 180ms · mount 900ms
//
// Deliberately cheap: performance.now() around steps that already exist, and the
// payload size read back off the Resource Timing entries the browser recorded
// anyway. Nothing here changes behaviour, and a browser without the timing API just
// prints one field fewer.

const REST_DOCS_PATH = '/rest/v1/user_docs'

/** One finished boot, as numbers — what `report()` prints, for consumers that need more than a
 *  console line (the anonymous performance sample, see app/perf/rum.ts). */
export interface BootSummary {
  /** First mark to report, in ms. */
  totalMs: number
  /** Each step in order: its label as passed to `mark`, how long it took, and its `detail`. */
  steps: { label: string; ms: number; detail?: string }[]
  /** Bytes the account's doc pulls cost, 0 when the browser withheld it. */
  bytes: number
}

type BootListener = (summary: BootSummary) => void
const bootListeners = new Set<BootListener>()
let lastBootSummary: BootSummary | null = null

/** Each listener gets its own copy, so one that edits what it was handed cannot change what the
 *  next one sees (or what a later subscriber is replayed). */
function copyOf(s: BootSummary): BootSummary {
  return { ...s, steps: s.steps.map((x) => ({ ...x })) }
}

/** Be told when a boot has been reported — and straight away, if one already has. Returns the
 *  unsubscribe function. Read-only: a listener cannot change what the trace does. */
export function onBootReport(listener: BootListener): () => void {
  bootListeners.add(listener)
  if (lastBootSummary) {
    try { listener(copyOf(lastBootSummary)) } catch { /* a consumer must never break the boot */ }
  }
  return () => { bootListeners.delete(listener) }
}

/** Test hook. */
export function __resetBootReports(): void {
  bootListeners.clear()
  lastBootSummary = null
}

export interface BootTrace {
  /** Close the current step and label the time it took. */
  mark(label: string): void
  /** Attach a number to the last mark (doc counts, etc.). */
  detail(text: string): void
  /** Wait for the workspace to paint and mark that as `label`. Resolves after the
   *  mark, so the caller can go on timing what happens next — the widget sandboxes
   *  booting behind the splash, which is often the largest slice of all and happens
   *  after the boot chain hands over. */
  afterPaint(label: string): Promise<void>
  /** `afterPaint` + `report`, for a boot with nothing to time after the paint. */
  finishAfterPaint(label: string): void
  /** Print the line. Safe to call once; later calls are ignored. */
  report(): void
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

/** Bytes the account's doc pulls actually cost, or 0 when the browser withheld it
 *  (cross-origin entries report 0 without Timing-Allow-Origin). */
function docPayloadBytes(): number {
  try {
    const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
    let bytes = 0
    for (const e of entries) {
      if (!e.name.includes(REST_DOCS_PATH)) continue
      bytes += e.encodedBodySize || e.transferSize || 0
    }
    return bytes
  } catch {
    return 0
  }
}

function human(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.round(bytes / 1024)} KB`
}

function ms(v: number): string {
  return v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${Math.round(v)}ms`
}

/** Run `cb` once the browser has painted what was just rendered. The timer is not a
 *  nicety: rAF never fires in a hidden tab, and a boot that finished in the
 *  background would otherwise never print its line. */
function afterPaint(cb: () => void): void {
  let done = false
  const once = () => {
    if (done) return
    done = true
    cb()
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(once))
  setTimeout(once, 3_000)
}

export function startBootTrace(): BootTrace {
  const t0 = now()
  let last = t0
  let reported = false
  const steps: string[] = []
  const rows: BootSummary['steps'] = []

  const trace: BootTrace = {
    mark(label: string) {
      const at = now()
      steps.push(`${label} ${ms(at - last)}`)
      rows.push({ label, ms: at - last })
      last = at
    },
    detail(text: string) {
      const i = steps.length - 1
      if (i >= 0) {
        steps[i] = `${steps[i]} (${text})`
        rows[i]!.detail = text
      }
    },
    afterPaint(label: string) {
      return new Promise<void>((resolve) => {
        afterPaint(() => {
          trace.mark(label)
          resolve()
        })
      })
    },
    finishAfterPaint(label: string) {
      void trace.afterPaint(label).then(() => trace.report())
    },
    report() {
      if (reported) return
      reported = true
      const bytes = docPayloadBytes()
      const payload = bytes ? ` (${human(bytes)} downloaded)` : ''
      const totalMs = now() - t0
      console.info(`[nexow] boot ${ms(totalMs)}${payload} — ${steps.join(' · ')}`)
      lastBootSummary = { totalMs, steps: rows.map((r) => ({ ...r })), bytes }
      for (const listener of bootListeners) {
        try { listener(copyOf(lastBootSummary)) } catch { /* a consumer must never break the boot */ }
      }
    }
  }
  return trace
}
