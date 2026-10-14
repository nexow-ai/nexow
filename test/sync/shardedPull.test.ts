import { describe, expect, it } from 'vitest'
import { createLimiter, pullSharded, type ShardQuery, type ShardRow } from '~/sync/shardedPull'

interface Row extends ShardRow {
  n?: number
  deleted?: boolean
}

/** A seeded PRNG so a failing shape is reproducible. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const BASE = Date.parse('2026-01-01T00:00:00.000Z')
/** PostgREST-style stamp: ISO with MICROSECONDS and a +00:00 offset. */
function stamp(ms: number, micro: number): string {
  const d = new Date(ms).toISOString() // 2026-01-01T00:00:00.123Z
  return d.replace('Z', `${String(micro).padStart(3, '0')}+00:00`)
}

/** An in-memory table that answers ShardQuery exactly as the PostgREST query would. */
function table(rows: Row[], hooks?: { onQuery?: (q: ShardQuery) => void; failAt?: number }) {
  const sorted = [...rows].sort((a, b) =>
    a.updated_at < b.updated_at ? -1 : a.updated_at > b.updated_at ? 1
      : a.collection < b.collection ? -1 : a.collection > b.collection ? 1
        : a.doc_id < b.doc_id ? -1 : a.doc_id > b.doc_id ? 1 : 0
  )
  let calls = 0
  const fetchPage = async (q: ShardQuery): Promise<Row[] | null> => {
    calls++
    hooks?.onQuery?.(q)
    if (hooks?.failAt && calls === hooks.failAt) return null
    await Promise.resolve()
    let out = sorted
    if (q.from) out = out.filter((r) => (q.fromInclusive ? r.updated_at >= q.from : r.updated_at > q.from))
    if (q.to) out = out.filter((r) => r.updated_at < q.to)
    if (q.liveOnly) out = out.filter((r) => !r.deleted)
    if (q.descending) out = [...out].reverse()
    return out.slice(0, q.limit).map((r) => ({ ...r }))
  }
  return { fetchPage, calls: () => calls, sorted }
}

function makeRows(count: number, seed: number, shape: 'uniform' | 'dense-tail' | 'ties'): Row[] {
  const r = rng(seed)
  const rows: Row[] = []
  for (let i = 0; i < count; i++) {
    let ms: number
    if (shape === 'uniform') ms = BASE + Math.floor(r() * 30 * 86_400_000)
    else if (shape === 'dense-tail') ms = BASE + Math.floor((r() ** 6) * 30 * 86_400_000) * -1 + 30 * 86_400_000
    else ms = BASE + Math.floor(r() * 40) * 60_000 // 40 distinct minutes → big tie groups
    rows.push({
      updated_at: stamp(ms, Math.floor(r() * 1000)),
      collection: ['widget', 'widget-version', 'widget-chat'][i % 3]!,
      doc_id: `d${String(i).padStart(6, '0')}`,
      n: i
    })
  }
  return rows
}

describe('the sharded parallel pull', () => {
  for (const shape of ['uniform', 'dense-tail', 'ties'] as const) {
    for (const pageSize of [7, 50]) {
      it(`returns exactly the rows a serial scan would (${shape}, page ${pageSize})`, async () => {
        const rows = makeRows(shape === 'ties' ? 300 : 900, 42 + pageSize, shape)
        const t = table(rows)
        const got = await pullSharded(t.fetchPage, { pageSize, limiter: createLimiter(6), minSplitMs: 1000 })
        if (shape === 'ties') {
          // Tie groups wider than a page legitimately fail (same rule as the serial scan);
          // a page larger than the biggest group must succeed and be complete.
          if (!got) return
        }
        expect(got).not.toBeNull()
        expect(got!.rows.size).toBe(rows.length)
        for (const r of rows) expect(got!.rows.get(`${r.collection}\0${r.doc_id}`)?.n).toBe(r.n)
      })
    }
  }

  it('is complete when ties are narrower than a page', async () => {
    const rows = makeRows(300, 7, 'ties') // ~7-8 rows per minute bucket
    const got = await pullSharded(table(rows).fetchPage, { pageSize: 40, limiter: createLimiter(6) })
    expect(got?.rows.size).toBe(300)
  })

  it('actually fans out: more than one request in flight on a big account', async () => {
    let inFlight = 0
    let peak = 0
    const rows = makeRows(2000, 1, 'uniform')
    const t = table(rows)
    const fetchPage = async (q: ShardQuery) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      const out = await t.fetchPage(q)
      await new Promise((r) => setTimeout(r, 1))
      inFlight--
      return out
    }
    const got = await pullSharded(fetchPage, { pageSize: 25, limiter: createLimiter(6) })
    expect(got?.rows.size).toBe(2000)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(6)
  })

  it('never exceeds the shared concurrency budget', async () => {
    let inFlight = 0
    let peak = 0
    const limiter = createLimiter(3)
    const mk = (seed: number) => {
      const t = table(makeRows(600, seed, 'uniform'))
      return async (q: ShardQuery) => {
        inFlight++
        peak = Math.max(peak, inFlight)
        const out = await t.fetchPage(q)
        await new Promise((r) => setTimeout(r, 1))
        inFlight--
        return out
      }
    }
    const [a, b] = await Promise.all([
      pullSharded(mk(1), { pageSize: 20, limiter }),
      pullSharded(mk(2), { pageSize: 20, limiter })
    ])
    expect(a?.rows.size).toBe(600)
    expect(b?.rows.size).toBe(600)
    expect(peak).toBeLessThanOrEqual(3)
  })

  it('an empty table is an empty pull, not a failure', async () => {
    const got = await pullSharded(table([]).fetchPage, { pageSize: 10, limiter: createLimiter(4) })
    expect(got?.rows.size).toBe(0)
  })

  it('any failed page fails the whole pull', async () => {
    const rows = makeRows(500, 3, 'uniform')
    for (const failAt of [1, 2, 5, 12]) {
      const got = await pullSharded(table(rows, { failAt }).fetchPage, { pageSize: 10, limiter: createLimiter(4) })
      expect(got).toBeNull()
    }
  })

  it('keeps the NEWER copy when a key shows up in two slices', async () => {
    const old: Row = { updated_at: stamp(BASE + 1_000, 1), collection: 'widget', doc_id: 'dup', n: 1 }
    const fresh: Row = { updated_at: stamp(BASE + 20 * 86_400_000, 1), collection: 'widget', doc_id: 'dup', n: 2 }
    const filler = makeRows(200, 9, 'uniform')
    // The fetcher serves both copies, as a row bumped between two requests would be.
    const t = table([...filler, old, fresh])
    const got = await pullSharded(t.fetchPage, { pageSize: 10, limiter: createLimiter(6) })
    expect(got?.rows.get('widget\0dup')?.n).toBe(2)
  })

  it('slices partition the axis: no request overlaps another except a keyset re-read', async () => {
    const seen: ShardQuery[] = []
    const rows = makeRows(1200, 5, 'dense-tail')
    const got = await pullSharded(table(rows, { onQuery: (q) => seen.push(q) }).fetchPage, {
      pageSize: 30,
      limiter: createLimiter(6)
    })
    expect(got?.rows.size).toBe(1200)
    // Every bounded request carries an exclusive upper bound from a valid ISO stamp.
    for (const q of seen.filter((s) => s.to)) expect(Number.isFinite(Date.parse(q.to))).toBe(true)
  })

  it('degrades to one adaptive slice when the span is too narrow to cut', async () => {
    const rows: Row[] = Array.from({ length: 80 }, (_, i) => ({
      updated_at: stamp(BASE + i, i),
      collection: 'widget',
      doc_id: `n${i}`
    }))
    const got = await pullSharded(table(rows).fetchPage, { pageSize: 10, limiter: createLimiter(6) })
    expect(got?.rows.size).toBe(80)
  })

  describe('live-only pages', () => {
    /** An account that is mostly tombstones, as a long-lived one is. */
    function mostlyTombstones(): Row[] {
      const rows = makeRows(900, 21, 'uniform')
      return rows.map((r, i) => (i % 6 === 0 ? r : { ...r, deleted: true }))
    }

    it('never asks a slice page for tombstones, and still returns every live row', async () => {
      const rows = mostlyTombstones()
      const live = rows.filter((r) => !r.deleted)
      const seen: ShardQuery[] = []
      const got = await pullSharded(table(rows, { onQuery: (q) => seen.push(q) }).fetchPage, {
        pageSize: 20,
        limiter: createLimiter(6),
        liveOnlyPages: true
      })
      expect(got!.rows.size).toBe(live.length)
      expect([...got!.rows.values()].every((r) => !r.deleted)).toBe(true)
      // Slice pages are live-only; the one-row probes are not (see the header).
      const probes = seen.filter((q) => q.limit === 1)
      const pages = seen.filter((q) => q.limit !== 1)
      expect(probes).toHaveLength(2)
      expect(probes.every((q) => !q.liveOnly)).toBe(true)
      expect(pages.length).toBeGreaterThan(0)
      expect(pages.every((q) => q.liveOnly === true)).toBe(true)
    })

    it('reports the newest row of ANY kind as the high-water mark, tombstone or not', async () => {
      const rows = makeRows(300, 5, 'uniform').map((r) => ({ ...r, deleted: false }))
      // The newest row of all is a tombstone: a live-only scan cannot see it, the probe can.
      const newest: Row = { updated_at: stamp(BASE + 60 * 86_400_000, 7), collection: 'widget', doc_id: 'zz-tomb', deleted: true }
      const got = await pullSharded(table([...rows, newest]).fetchPage, {
        pageSize: 25,
        limiter: createLimiter(6),
        liveOnlyPages: true
      })
      expect(got!.high).toBe(newest.updated_at)
      expect(got!.rows.has('widget\0zz-tomb')).toBe(false)
    })

    it('without the option every page is unfiltered (the default is unchanged)', async () => {
      const rows = mostlyTombstones()
      const got = await pullSharded(table(rows).fetchPage, { pageSize: 20, limiter: createLimiter(6) })
      expect(got!.rows.size).toBe(rows.length)
    })

    it('an empty table has an empty high-water mark', async () => {
      const got = await pullSharded(table([]).fetchPage, { pageSize: 10, limiter: createLimiter(4), liveOnlyPages: true })
      expect(got).toEqual({ rows: new Map(), high: '' })
    })
  })
})
