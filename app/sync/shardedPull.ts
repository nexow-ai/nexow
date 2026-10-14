// THE PARALLEL FULL PULL — a keyset scan that splits itself.
//
// A cold boot pulls every doc of the account. The scan is keyset-paginated on updated_at,
// which is serial by construction (each page's cursor comes out of the page before it), so
// the cost is `pages × round trip` — 74k docs at 500 a page is ~150 sequential requests,
// and the boot waits for all of them with nothing on screen. Splitting the scan BY
// COLLECTION (the boot's three streams) only helps as far as the largest collection; one
// stream still dominates.
//
// This splits it by TIME instead, and adaptively:
//
//   1. Two one-row probes (oldest, newest) bound the data in time.
//   2. That span is cut into a handful of equal slices, scanned concurrently.
//   3. Any slice whose page comes back FULL is dense by definition, so the rest of its range
//      is halved on the spot and the far half becomes a new slice for the pool. Dense
//      stretches therefore subdivide until the pool is saturated, while sparse stretches
//      finish after one cheap request — no up-front knowledge of how the account's writes
//      are distributed over time.
//
// CORRECTNESS (each is a way a parallel scan could lose or duplicate a row):
//   * Slices partition the time axis exactly: a slice reads [from, to) with `to` EXCLUSIVE
//     and its neighbour reads [to, …) with `from` INCLUSIVE, both against the SAME literal,
//     so a row on the boundary belongs to exactly one of them whatever its precision.
//   * Inside a slice the cursor is the previous page's last raw timestamp, read INCLUSIVELY
//     (`>=`), so an equal-timestamp group straddling a page boundary is re-read, not
//     skipped — the same tie-safety rule the serial scan has. The per-key map de-dupes.
//   * When two copies of one key arrive (a row bumped between requests lands in two slices),
//     the one with the newer updated_at wins, regardless of arrival order.
//   * Any failed page fails the whole pull (returns null). The caller falls back to the
//     serial scan rather than keep a hole.
//   * A tie group of at least a full page cannot be advanced past by timestamp alone; like
//     the serial scan, that is reported as a failure.
//
// LIVE-ONLY PAGES (`liveOnlyPages`). On a long-lived account most of user_docs is
// TOMBSTONES (one per deleted doc, kept forever so offline devices learn of the delete) — on
// the account that prompted this, 83% of 75k rows. A fresh cache throws every one of them
// away, so the slice pages ask for live rows only. The probes do NOT: they are unfiltered,
// so the newest one is the high-water mark of EVERYTHING — tombstones included — taken before
// any page is read. That mark is returned as `high`, and it is what makes skipping the
// tombstones safe: a doc deleted (or edited, or created) while the scan was running has an
// updated_at at or above `high`, so one catch-up read WITH tombstones from `high` (minus the
// usual commit-skew window) closes the gap the scan could not see. The caller owns that read.
//
// A pure module: the query is injected (`ShardFetcher`), so the algorithm is tested against
// an in-memory table with no Supabase in sight.

export interface ShardRow {
  updated_at: string
  collection: string
  doc_id: string
}

export interface ShardQuery {
  /** Lower bound on updated_at; '' = unbounded below. */
  from: string
  /** `>=` when true, `>` when false. Ignored when `from` is ''. */
  fromInclusive: boolean
  /** EXCLUSIVE upper bound on updated_at; '' = unbounded above. */
  to: string
  limit: number
  /** Newest first (the max probe). Rows are otherwise (updated_at, collection, doc_id) ascending. */
  descending?: boolean
  /** Skip tombstones. Set on slice pages when the pull asked for it; never on the probes. */
  liveOnly?: boolean
}

export type ShardFetcher<T extends ShardRow> = (q: ShardQuery) => Promise<T[] | null>

/** A FIFO concurrency limiter, shared across every scan that should draw on one budget. */
export interface Limiter {
  run<T>(task: () => Promise<T>): Promise<T>
}

export function createLimiter(max: number): Limiter {
  let active = 0
  const waiting: (() => void)[] = []
  const next = () => {
    if (active >= max) return
    const go = waiting.shift()
    if (go) {
      active++
      go()
    }
  }
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting.push(() => {
          task().then(resolve, reject).finally(() => {
            active--
            next()
          })
        })
        next()
      })
    }
  }
}

interface Shard {
  from: string
  fromInclusive: boolean
  to: string
}

export interface PullOptions {
  pageSize: number
  limiter: Limiter
  /** Slices the span is cut into before any adaptive splitting. */
  initialShards?: number
  /** A range narrower than twice this is not split further. */
  minSplitMs?: number
  /** Called with each page's row count as it lands (the boot's progress bar). */
  onPage?: (rows: number) => void
  /** Ask the slice pages for live rows only — see the header for what the caller then owes. */
  liveOnlyPages?: boolean
}

export interface ShardedPullResult<T extends ShardRow> {
  /** The newest copy of every key the slices returned. */
  rows: Map<string, T>
  /** updated_at of the newest row of ANY kind (tombstones included) when the scan started;
   *  '' for an empty table. The catch-up read starts here. */
  high: string
}

const keyOf = (r: ShardRow) => `${r.collection}\0${r.doc_id}`

/**
 * Every row the fetcher can reach, or null when any request failed.
 * The map is keyed by (collection, doc_id) and holds the newest copy of each.
 */
export async function pullSharded<T extends ShardRow>(
  fetchPage: ShardFetcher<T>,
  opts: PullOptions
): Promise<ShardedPullResult<T> | null> {
  const { pageSize, limiter, onPage } = opts
  const minSplitMs = opts.minSplitMs ?? 1_000
  const wanted = Math.max(1, opts.initialShards ?? 6)
  const byKey = new Map<string, T>()
  let failed = false

  const probe = (descending: boolean) =>
    limiter.run(() => fetchPage({ from: '', fromInclusive: false, to: '', limit: 1, descending }))
  const [oldest, newest] = await Promise.all([probe(false), probe(true)])
  if (!oldest || !newest) return null
  if (!oldest.length || !newest.length) return { rows: byKey, high: '' } // nothing to pull
  const high = newest[0]!.updated_at
  const lowMs = Date.parse(oldest[0]!.updated_at)
  const highMs = Date.parse(newest[0]!.updated_at)
  // A timestamp we cannot read gives no axis to cut: one slice, which still adapts
  // (its splits fall back to "no split" below) — i.e. exactly the serial scan.
  const span = highMs - lowMs
  const cuts: string[] = []
  if (Number.isFinite(span) && span >= minSplitMs * 2 && wanted > 1) {
    for (let i = 1; i < wanted; i++) cuts.push(new Date(Math.floor(lowMs + (span * i) / wanted)).toISOString())
  }
  // Drop duplicate cuts (a tiny span rounds several to the same millisecond).
  const bounds = [...new Set(cuts)]
  const shards: Shard[] = []
  let prev = ''
  for (const b of bounds) {
    shards.push({ from: prev, fromInclusive: prev !== '', to: b })
    prev = b
  }
  shards.push({ from: prev, fromInclusive: prev !== '', to: '' })

  const running: Promise<void>[] = []
  const spawn = (s: Shard) => {
    running.push(runShard(s))
  }

  async function runShard(s: Shard): Promise<void> {
    let { from, fromInclusive: inclusive, to } = s
    for (;;) {
      if (failed) return
      const q: ShardQuery = { from, fromInclusive: inclusive, to, limit: pageSize, liveOnly: opts.liveOnlyPages === true }
      const page = await limiter.run(() => fetchPage(q))
      if (!page) {
        failed = true
        return
      }
      for (const row of page) {
        const k = keyOf(row)
        const have = byKey.get(k)
        if (!have || row.updated_at >= have.updated_at) byKey.set(k, row)
      }
      onPage?.(page.length)
      if (page.length < pageSize) return
      const last = page[page.length - 1]!.updated_at
      if (inclusive && last === from) {
        failed = true // a tie group at least a page wide: timestamps alone cannot advance
        return
      }
      from = last
      inclusive = true
      // A full page means this stretch is dense: hand the far half of what remains to the pool.
      const loMs = Date.parse(last)
      const hiMs = to ? Date.parse(to) : highMs + 1
      if (Number.isFinite(loMs) && Number.isFinite(hiMs) && hiMs - loMs >= minSplitMs * 2) {
        const midMs = Math.floor((loMs + hiMs) / 2)
        if (midMs > loMs) {
          const mid = new Date(midMs).toISOString()
          spawn({ from: mid, fromInclusive: true, to })
          to = mid
        }
      }
    }
  }

  for (const s of shards) spawn(s)
  // Shards spawn shards: keep awaiting whatever has been added since the last look.
  let awaited = 0
  while (awaited < running.length) {
    const upto = running.length
    await Promise.all(running.slice(awaited, upto))
    awaited = upto
  }
  return failed ? null : { rows: byKey, high }
}
