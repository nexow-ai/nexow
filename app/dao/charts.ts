// Pure maths behind the DAO's charts: clean axis maxima and ticks, compact numbers,
// and the running approve/deny tally a proposal's momentum chart draws. Kept out of
// the components so the numbers can be tested without rendering anything.

/** The smallest "clean" number (1, 2, 2.5, 5 × 10ⁿ) at or above `v`; 1 for an empty
 *  series, so an all-zero chart still has an axis to sit on. */
export function niceMax(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 1
  const exp = Math.floor(Math.log10(v))
  const base = 10 ** exp
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * base >= v) return step * base
  }
  return 10 * base
}

/** Evenly spaced axis ticks from 0 to `max` (inclusive). Whole numbers only when the
 *  max allows it, so a "votes" axis never reads 0.5. */
export function ticks(max: number, count = 3): number[] {
  // Fewer ticks rather than a dirty one: 25 over 2 steps would be 12.5 (or a rounded
  // 13 that the grid line doesn't sit on), so it falls back to 0 and 25.
  let steps = Math.max(1, count)
  if (max >= 1) {
    while (steps > 1 && !Number.isInteger(max / steps)) steps--
  }
  return Array.from({ length: steps + 1 }, (_, i) => (max / steps) * i)
}

const compactFmt = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const fullFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 })

/** In full under 10,000 (1,284); compact above (12.9K). */
export function compact(v: number): string {
  return Math.abs(v) >= 10_000 ? compactFmt.format(v) : fullFmt.format(v)
}

export interface MomentumPoint {
  /** ms since epoch */
  t: number
  yes: number
  no: number
}

/**
 * The running tally of a ballot, one point per vote: approve and deny weight as they
 * stood after each vote, from 0 at the opening. Vetoes are the council's, not the
 * tally's, and are left out. Votes before the opening or after `end` are clamped in.
 */
export function momentum(
  votes: { createdAt: string; choice: 'approve' | 'deny' | 'veto'; weight: number }[],
  start: number,
  end: number
): MomentumPoint[] {
  const points: MomentumPoint[] = [{ t: start, yes: 0, no: 0 }]
  let yes = 0
  let no = 0
  const sorted = votes
    .filter(v => v.choice !== 'veto')
    .map(v => ({ ...v, t: Math.min(end, Math.max(start, Date.parse(v.createdAt))) }))
    .filter(v => Number.isFinite(v.t))
    .sort((a, b) => a.t - b.t)
  for (const v of sorted) {
    if (v.choice === 'approve') yes += v.weight
    else no += v.weight
    points.push({ t: v.t, yes, no })
  }
  return points
}

/** Approvals a proposal needs to pass: `pct` % of every vote that exists, rounded up
 *  (the YesVotePercentage threshold is against the whole supply, not the turnout). */
export function votesToPass(pct: number | null | undefined, totalWeight: number): number | null {
  if (pct == null || !Number.isFinite(pct) || totalWeight <= 0) return null
  return Math.max(1, Math.ceil((pct / 100) * totalWeight))
}
