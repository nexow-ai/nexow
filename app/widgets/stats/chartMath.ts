// Pure geometry + formatting for the Stats tab's SVG charts. No DOM, no Vue —
// unit-testable, and shared by the live (per-second samples) and history
// (per-minute rollups) views so the two can't disagree about how a series
// becomes a path.
//
// Charts draw in the house 0–100 viewBox stretched with preserveAspectRatio
// "none" (see BotRunSparkline), so all x/y here are percentages.

export interface SeriesPoint {
  t: number
  v: number | null
}

/** Average points into `buckets` fixed windows starting at `since`. A bucket
 *  with no points is null — a GAP in the chart (widget not running), which is
 *  different from measuring zero. */
export function bucketSeries(
  points: SeriesPoint[],
  since: number,
  bucketMs: number,
  buckets: number
): (number | null)[] {
  const sums = new Array<number>(buckets).fill(0)
  const counts = new Array<number>(buckets).fill(0)
  for (const p of points) {
    if (p.v === null) continue
    const i = Math.floor((p.t - since) / bucketMs)
    if (i < 0 || i >= buckets) continue
    sums[i]! += p.v
    counts[i]!++
  }
  return sums.map((s, i) => (counts[i]! > 0 ? s / counts[i]! : null))
}

/**
 * Like bucketSeries, but SUMS each bucket (counts, tokens, credits): an empty bucket is 0,
 * not null, because "nothing happened" is a real reading for an event count.
 */
export function sumSeries(
  points: SeriesPoint[],
  since: number,
  bucketMs: number,
  buckets: number
): number[] {
  const sums = new Array<number>(buckets).fill(0)
  for (const p of points) {
    if (p.v === null) continue
    const i = Math.floor((p.t - since) / bucketMs)
    if (i < 0 || i >= buckets) continue
    sums[i]! += p.v
  }
  return sums
}

/** Smallest 1/2/5×10^k at or above v — a stable, readable chart ceiling. */
export function niceMax(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 1
  const mag = Math.pow(10, Math.floor(Math.log10(v)))
  for (const m of [1, 2, 5, 10]) {
    if (v <= m * mag) return m * mag
  }
  return 10 * mag
}

function xAt(i: number, n: number): number {
  return n <= 1 ? 50 : (i / (n - 1)) * 100
}

function yAt(v: number, max: number): number {
  const clamped = Math.max(0, Math.min(1, max > 0 ? v / max : 0))
  return 100 - clamped * 100
}

/** Contiguous non-null runs of the series, as [startIndex, values[]] pairs. */
function runs(values: (number | null)[]): Array<{ start: number; vs: number[] }> {
  const out: Array<{ start: number; vs: number[] }> = []
  let current: { start: number; vs: number[] } | null = null
  values.forEach((v, i) => {
    if (v === null) {
      current = null
      return
    }
    if (!current) {
      current = { start: i, vs: [] }
      out.push(current)
    }
    current.vs.push(v)
  })
  return out
}

/** Half-width of the dash standing in for a one-point run. An SVG `M` with no
 *  `L` strokes nothing, so a widget's first minute of history — one filled
 *  bucket in a 60-bucket window — was invisible. */
const LONE_POINT_HALF = 0.8

function loneSpan(x: number): [string, string] {
  return [Math.max(0, x - LONE_POINT_HALF).toFixed(2), Math.min(100, x + LONE_POINT_HALF).toFixed(2)]
}

/** The series' stroke path. Nulls break the line — a gap, not a zero. */
export function pathD(values: (number | null)[], max: number): string {
  const n = values.length
  return runs(values)
    .map(({ start, vs }) => {
      if (vs.length === 1) {
        const [x0, x1] = loneSpan(xAt(start, n))
        const y = yAt(vs[0]!, max).toFixed(2)
        return `M${x0} ${y}L${x1} ${y}`
      }
      return vs
        .map((v, j) => `${j === 0 ? 'M' : 'L'}${xAt(start + j, n).toFixed(2)} ${yAt(v, max).toFixed(2)}`)
        .join('')
    })
    .join('')
}

/** The filled area under the series: one closed subpath per contiguous run. */
export function areaD(values: (number | null)[], max: number): string {
  const n = values.length
  return runs(values)
    .map(({ start, vs }) => {
      if (vs.length === 1) {
        const [x0, x1] = loneSpan(xAt(start, n))
        const y = yAt(vs[0]!, max).toFixed(2)
        return `M${x0} 100L${x0} ${y}L${x1} ${y}L${x1} 100Z`
      }
      const x0 = xAt(start, n).toFixed(2)
      const x1 = xAt(start + vs.length - 1, n).toFixed(2)
      const line = vs
        .map((v, j) => `L${xAt(start + j, n).toFixed(2)} ${yAt(v, max).toFixed(2)}`)
        .join('')
      return `M${x0} 100${line}L${x1} 100Z`
    })
    .join('')
}

// --- formatters --------------------------------------------------------------

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0 B'
  if (n < 1024) return `${Math.round(n)} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

/** Bytes over a wall-clock window as a per-second rate. */
export function formatBytesRate(bytes: number, winMs: number): string {
  if (winMs <= 0) return `${formatBytes(0)}/s`
  return `${formatBytes((bytes / winMs) * 1000)}/s`
}

export function formatPct(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0%'
  return n > 0 && n < 1 ? '<1%' : `${Math.round(n)}%`
}

export function formatMs(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0ms'
  if (n < 1000) return `${n < 10 ? n.toFixed(1) : Math.round(n)}ms`
  return `${(n / 1000).toFixed(1)}s`
}

export function formatCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0'
  if (n < 1000) return `${Math.round(n)}`
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}
