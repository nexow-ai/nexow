// The anonymous performance sample the app sends once per session (POST /api/rum).
//
// WHAT IT IS. A handful of timings and coarse device buckets — how long the boot took and
// where, the Core Web Vitals, how much of the main thread long tasks used — so a regression
// shows up on real devices and not only on the machine that built it.
//
// WHAT IT IS NOT. There is no account id, no email, no IP (the route never reads or stores
// one), no URL or path, no user-agent string, no widget or workspace content, and no timing
// finer than the boot's own steps. Device facts are BUCKETS (cores 5-8, memory 4 GB), not
// values, so a sample cannot single out a machine. docs/performance-telemetry.md lists every
// field and says how to switch it off.
//
// This module is the allow-list. The route builds its insert from `parseRumSample`'s output
// only, so a client that sends extra fields (or a future client that sends something it should
// not) cannot get them stored: unknown keys are dropped, every value is clamped to a sane
// range, and anything outside the enumerations is a rejected sample, not a stored one.

export const RUM_VERSION = 1

const DEVICES = ['phone', 'tablet', 'desktop'] as const
const CORES = ['1-2', '3-4', '5-8', '9+', 'unknown'] as const
const MEMORY = ['<=2', '4', '8+', 'unknown'] as const
const NETWORKS = ['slow-2g', '2g', '3g', '4g', 'unknown'] as const
const BOOTS = ['cold', 'snapshot', 'offline', 'unknown'] as const
const STEP_KEYS = ['migrate', 'hydrate', 'layout', 'mount', 'widgets', 'posters'] as const

/** Longest duration any field may carry: ten minutes. A boot that long is a bug report, and a
 *  value beyond it is a client error or an attempt to skew the percentiles. */
const MAX_MS = 600_000
const MAX_LONG_TASKS = 100_000
const MAX_LONG_TASK_MS = 3_600_000

export interface RumSample {
  build: string
  device: (typeof DEVICES)[number]
  cores: (typeof CORES)[number]
  mem: (typeof MEMORY)[number]
  net: (typeof NETWORKS)[number]
  boot: (typeof BOOTS)[number]
  bootMs: number | null
  steps: Partial<Record<(typeof STEP_KEYS)[number], number>>
  lcpMs: number | null
  cls: number | null
  inpMs: number | null
  longTasks: number
  longTaskMs: number
}

export type RumParse = { ok: true; value: RumSample } | { ok: false; reason: string }

function oneOf<T extends readonly string[]>(list: T, value: unknown): T[number] | null {
  return typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T[number]) : null
}

/** A finite, non-negative number within `max`, rounded to an integer — or null when absent. */
function ms(value: unknown, max: number): number | null | undefined {
  if (value === null || value === undefined) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) return undefined
  return Math.round(value)
}

export function parseRumSample(raw: unknown): RumParse {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'not an object' }
  const b = raw as Record<string, unknown>
  if (b.v !== RUM_VERSION) return { ok: false, reason: 'unsupported version' }

  if (typeof b.build !== 'string' || !/^[0-9A-Za-z.+_-]{1,40}$/.test(b.build)) return { ok: false, reason: 'build' }

  const device = oneOf(DEVICES, b.device)
  const cores = oneOf(CORES, b.cores)
  const mem = oneOf(MEMORY, b.mem)
  const net = oneOf(NETWORKS, b.net)
  const boot = oneOf(BOOTS, b.boot)
  if (!device || !cores || !mem || !net || !boot) return { ok: false, reason: 'bucket' }

  const bootMs = ms(b.bootMs, MAX_MS)
  const lcpMs = ms(b.lcp, MAX_MS)
  const inpMs = ms(b.inp, MAX_MS)
  if (bootMs === undefined || lcpMs === undefined || inpMs === undefined) return { ok: false, reason: 'timing' }

  let cls: number | null = null
  if (b.cls !== null && b.cls !== undefined) {
    if (typeof b.cls !== 'number' || !Number.isFinite(b.cls) || b.cls < 0 || b.cls > 100) return { ok: false, reason: 'cls' }
    cls = Math.round(b.cls * 1000) / 1000
  }

  const longTasks = ms(b.longTasks ?? 0, MAX_LONG_TASKS)
  const longTaskMs = ms(b.longTaskMs ?? 0, MAX_LONG_TASK_MS)
  if (longTasks == null || longTaskMs == null) return { ok: false, reason: 'long tasks' }

  const steps: RumSample['steps'] = {}
  if (b.steps !== undefined && b.steps !== null) {
    if (typeof b.steps !== 'object' || Array.isArray(b.steps)) return { ok: false, reason: 'steps' }
    const s = b.steps as Record<string, unknown>
    for (const key of STEP_KEYS) {
      const v = ms(s[key], MAX_MS)
      if (v === undefined) return { ok: false, reason: `step ${key}` }
      if (v !== null) steps[key] = v
    }
  }

  // A sample with nothing measured says nothing; don't store a row of buckets alone.
  if (bootMs === null && lcpMs === null && inpMs === null && cls === null && !Object.keys(steps).length) {
    return { ok: false, reason: 'empty' }
  }

  return { ok: true, value: { build: b.build, device, cores, mem, net, boot, bootMs, steps, lcpMs, cls, inpMs, longTasks, longTaskMs } }
}

/** The `perf_samples` insert for a parsed sample (column names per migration 0163). */
export function rumRow(s: RumSample) {
  return {
    build: s.build,
    device: s.device,
    cores: s.cores,
    mem: s.mem,
    net: s.net,
    boot: s.boot,
    boot_ms: s.bootMs,
    migrate_ms: s.steps.migrate ?? null,
    hydrate_ms: s.steps.hydrate ?? null,
    layout_ms: s.steps.layout ?? null,
    mount_ms: s.steps.mount ?? null,
    widgets_ms: s.steps.widgets ?? null,
    posters_ms: s.steps.posters ?? null,
    lcp_ms: s.lcpMs,
    cls: s.cls,
    inp_ms: s.inpMs,
    long_tasks: s.longTasks,
    long_task_ms: s.longTaskMs
  }
}
