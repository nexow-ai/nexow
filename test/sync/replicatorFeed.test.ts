// @vitest-environment happy-dom
//
// The replicator's FETCH side, against a scriptable Supabase stub: keyset
// pagination that survives equal-timestamp groups (batched upserts share one
// trigger now()), the buffered delta pull (a multi-page pull applies ONCE — a tree
// doc must never fan out before the screen docs it references), the trailing-edge
// re-run (an event arriving while a pull's query is on the wire re-pulls), the
// 30s watermark skew (updated_at is transaction-START time), and the channel
// generation guard (removeChannel delivers a final CLOSED to the removed channel's
// callback, which must not re-trigger the resubscribe loop).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref, type Ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  applyRemoteRows,
  feedStatus,
  hydrateDeferredCollections,
  BOOT_PAGE_ATTEMPTS,
  hydrateFromCloud,
  registerCollectionApplier,
  startDocFeed,
  stopDocFeed,
  DEFERRED_HYDRATION_COLLECTIONS,
  __resetReplicator
} from '~/sync/replicator'
import { cacheDelete, cacheGet, cacheGetAll, cacheHas, cacheSet, watermark, __resetDocCache } from '~/sync/cache'
import { __resetOutbox } from '~/sync/outbox'
import { setSyncSession } from '~/sync/session'
import { setStorageMode } from '~/sync/mode'
import { __resetLocalMirror, WORKSPACES_KEY } from '~/sync/localMirror'
import { triggerWake, __resetWake } from '~/sync/wake'
import { flushBootSnapshot } from '~/sync/bootSnapshot'
import type { DocRow } from '~/sync/docTypes'

const USER = 'user-feed'
const BASE = Date.parse('2026-07-14T00:00:00.000Z')

/** Server-clock ISO stamps, seconds apart. */
const t = (n: number) => new Date(BASE + n * 1000).toISOString()

interface Rec {
  collection: string
  doc_id: string
  data: unknown
  deleted: boolean
  origin: string | null
  updated_at: string
}

function rec(collection: string, docId: string, data: unknown, updatedAt: string): Rec {
  return { collection, doc_id: docId, data, deleted: false, origin: 'peer:1', updated_at: updatedAt }
}

// ---- the scriptable Supabase stub -------------------------------------------------

const serverRows: Rec[] = []
let selectCount = 0
/** When set, the NEXT select snapshots the table, then waits here before answering
 *  (models a query already executed server-side while the response is in flight). */
let selectGate: Promise<void> | null = null
/** Fail the next N selects (models a network drop mid-pull). */
let failSelects = 0
/** Tombstone rows the stub has SENT — what a live-only pull exists to keep small. */
let tombstonesSent = 0
/** Runs at the start of each select, before the table is read: lets a test change the
 *  server between a scan's pages and its catch-up read (a doc deleted mid-boot). */
let beforeSelect: ((info: { gt: string | null; live: boolean; limit: number | null }) => void) | null = null

function makeQuery() {
  let gtVal: string | null = null
  let gteVal: string | null = null
  let ltVal: string | null = null
  let descending = false
  let lim: number | null = null
  let onlyCollections: string[] | null = null
  let exceptCollections: string[] | null = null
  let onlyDocIds: string[] | null = null
  let eqCollection: string | null = null
  let eqDeleted: boolean | null = null
  const q = {
    select: () => q,
    eq: (col: string, v: unknown) => {
      if (col === 'collection') eqCollection = String(v)
      if (col === 'deleted') eqDeleted = v === true
      return q
    },
    // Only updated_at's direction matters: the sharded boot scan's max probe reads newest-first.
    order: (col: string, opts?: { ascending?: boolean }) => {
      if (col === 'updated_at' && opts?.ascending === false) descending = true
      return q
    },
    lt: (_col: string, v: string) => ((ltVal = v), q),
    gt: (_col: string, v: string) => ((gtVal = v), q),
    gte: (_col: string, v: string) => ((gteVal = v), q),
    // The split boot hydration scopes its two halves by collection: the first pull
    // skips the deferred ones, the second asks for exactly those.
    // ...and the targeted active-version fetch narrows by doc_id within one
    // collection, so the stub has to tell the two `in`s apart by column.
    in: (col: string, v: string[]) => {
      if (col === 'doc_id') onlyDocIds = v
      else onlyCollections = v
      return q
    },
    not: (_col: string, _op: string, v: string) => ((exceptCollections = v.replace(/[()]/g, '').split(',')), q),
    limit: (n: number) => ((lim = n), q),
    then(resolve: (v: { data: Rec[] | null; error: { message: string } | null }) => void, reject: (e: unknown) => void) {
      selectCount++
      beforeSelect?.({ gt: gtVal, live: eqDeleted === false, limit: lim })
      const snapshot = serverRows.map((r) => ({ ...r }))
      const gate = selectGate
      selectGate = null
      const fail = failSelects > 0
      if (fail) failSelects--
      void (async () => {
        if (gate) await gate
        if (fail) return { data: null, error: { message: 'network down' } }
        let rows = snapshot
        if (gtVal != null) rows = rows.filter((r) => r.updated_at > gtVal!)
        if (gteVal != null) rows = rows.filter((r) => r.updated_at >= gteVal!)
        if (ltVal != null) rows = rows.filter((r) => r.updated_at < ltVal!)
        if (eqCollection != null) rows = rows.filter((r) => r.collection === eqCollection)
        if (eqDeleted != null) rows = rows.filter((r) => r.deleted === eqDeleted)
        if (onlyDocIds) rows = rows.filter((r) => onlyDocIds!.includes(r.doc_id))
        if (onlyCollections) rows = rows.filter((r) => onlyCollections!.includes(r.collection))
        if (exceptCollections) rows = rows.filter((r) => !exceptCollections!.includes(r.collection))
        rows.sort((a, b) =>
          a.updated_at < b.updated_at ? -1 : a.updated_at > b.updated_at ? 1
            : a.collection < b.collection ? -1 : a.collection > b.collection ? 1
              : a.doc_id < b.doc_id ? -1 : a.doc_id > b.doc_id ? 1 : 0
        )
        if (descending) rows.reverse()
        if (lim != null) rows = rows.slice(0, lim)
        tombstonesSent += rows.filter((r) => r.deleted).length
        return { data: rows, error: null as null }
      })().then(resolve, reject)
    }
  }
  return q
}

interface StubChannel {
  handler: ((payload: unknown) => void) | null
  cb: ((status: string) => void) | null
  on: (t: string, f: unknown, fn: (p: unknown) => void) => StubChannel
  subscribe: (cb: (s: string) => void) => StubChannel
  emit: (s: string) => void
}

const channels: StubChannel[] = []
const removedChannels: StubChannel[] = []

const client = {
  auth: {
    getSession: async () => ({
      data: {
        session: {
          user: { id: USER },
          access_token: 'a',
          refresh_token: 'r',
          expires_at: 9_999_999_999 // far future — liveUid never detours into a refresh
        }
      },
      error: null
    }),
    refreshSession: async () => ({ data: { session: null }, error: null })
  },
  from: () => makeQuery(),
  channel() {
    const ch: StubChannel = {
      handler: null,
      cb: null,
      on(_type, _filter, fn) {
        ch.handler = fn as (p: unknown) => void
        return ch
      },
      subscribe(cb) {
        ch.cb = cb
        return ch
      },
      emit(status) {
        ch.cb?.(status)
      }
    }
    channels.push(ch)
    return ch
  },
  async removeChannel(ch: StubChannel) {
    removedChannels.push(ch)
    return 'ok'
  }
} as unknown as SupabaseClient

const user: Ref<{ sub?: string; id?: string } | null> = ref(null)

beforeEach(() => {
  serverRows.length = 0
  channels.length = 0
  removedChannels.length = 0
  selectCount = 0
  selectGate = null
  failSelects = 0
  tombstonesSent = 0
  beforeSelect = null
  __resetWake()
  __resetReplicator()
  __resetDocCache()
  __resetOutbox()
  __resetLocalMirror()
  localStorage.clear()
  user.value = { sub: USER, id: USER }
  setSyncSession(client, user)
  setStorageMode('cloud')
})

afterEach(() => {
  stopDocFeed()
  setStorageMode('local')
  __resetReplicator()
  __resetDocCache()
  __resetOutbox()
  __resetLocalMirror()
  localStorage.clear()
  vi.useRealTimers()
})

describe('keyset pagination (tie-safe fetch)', () => {
  // Regression: pages were cut with strict gt(updated_at) + limit(500), so an
  // equal-timestamp group straddling the page boundary was skipped forever — and
  // hydration's OFFSET .range() scan had the same hole under concurrent bumps.
  // Rows written in one batched upsert ALL share the trigger's now().
  it('hydration crosses a tie group straddling the page boundary without losing docs', async () => {
    // 600 docs; rows 450..549 share ONE timestamp (a migration-style batch), so the
    // first 500-row page ends INSIDE the tie group.
    for (let i = 0; i < 600; i++) {
      const ts = i < 450 ? t(i) : i < 550 ? t(450) : t(i)
      serverRows.push(rec('widget', `w${String(i).padStart(3, '0')}`, { widgetId: `w${i}` }, ts))
    }

    await hydrateFromCloud()

    expect(cacheGetAll('widget')).toHaveLength(600) // nothing skipped at the boundary
    expect(watermark()).toBe(t(599))
    expect(selectCount).toBeGreaterThanOrEqual(2) // it actually paged
  })
})

// The boot pull used to download EVERY doc before the canvas could paint, including
// the four collections nothing on that first frame reads — and which grow forever.
describe('split boot hydration', () => {
  it('boots without the deferred collections, then folds them in behind the app', async () => {
    serverRows.push(rec('widget', 'w1', { widgetId: 'w1' }, t(1)))
    serverRows.push(rec('thumbnail', 'w1', { id: 'w1', dataUrl: 'data:image/jpeg;base64,x' }, t(2)))
    serverRows.push(rec('usage', 'u1', { id: 'u1', time: 1 }, t(3)))
    serverRows.push(rec('notice', 'n1', { id: 'n1', at: 1 }, t(4)))
    serverRows.push(rec('copilot', 'c1', { id: 'c1' }, t(5)))

    const { rows } = await hydrateFromCloud()

    expect(rows).toBe(1)
    expect(cacheHas('widget', 'w1')).toBe(true)
    for (const c of DEFERRED_HYDRATION_COLLECTIONS) expect(cacheGetAll(c)).toHaveLength(0)

    // Landing late is only safe because these arrive through the SAME applier
    // fan-out a remote change uses — that is what refreshes the Usage / Notices /
    // Copilot surfaces. (Previews have no applier and need none: loadThumbnails()
    // re-reads every time a panel opens.)
    const applied: string[] = []
    for (const c of DEFERRED_HYDRATION_COLLECTIONS) registerCollectionApplier(c, (ids) => applied.push(`${c}:${ids.join()}`))

    await hydrateDeferredCollections()

    expect(cacheHas('thumbnail', 'w1')).toBe(true)
    expect(cacheHas('usage', 'u1')).toBe(true)
    expect(cacheHas('notice', 'n1')).toBe(true)
    expect(cacheHas('copilot', 'c1')).toBe(true)
    expect(applied.sort()).toEqual(['copilot:c1', 'notice:n1', 'thumbnail:w1', 'usage:u1'])
    // The watermark ends where a single full pull would have left it, so the delta
    // feed picks up from the right place.
    expect(watermark()).toBe(t(5))
  })

  // Fetching active versions by id was tried and withdrawn: PostgREST `in.(…)` of
  // `<uuid>:<uuid>` ids is refused or truncated at the edge, and a miss is an empty
  // box. Versions and chats therefore come down with the boot pull again.
  describe('device snapshot boot', () => {
    /** A second "page load": same device (the fake IndexedDB persists), empty memory. */
    async function reload() {
      await flushBootSnapshot()
      stopDocFeed()
      __resetDocCache()
      selectCount = 0
    }

    it('restores from the snapshot and pulls only what changed since', async () => {
      // The delta re-reads a 30s window behind the watermark (the newest row, v1, is always
      // in it); w1 is older than that window and must NOT come down again.
      serverRows.push(rec('widget', 'w1', { widgetId: 'w1' }, t(-200)))
      serverRows.push(rec('library', 'w1:v1', { widgetId: 'w1', version: { id: 'v1', code: 'old' } }, t(-90)))
      const first = await hydrateFromCloud()
      expect(first.delta).toBeUndefined()
      await reload()

      serverRows.push(rec('widget', 'w2', { widgetId: 'w2' }, t(600)))
      const second = await hydrateFromCloud()

      expect(second.delta).toBe(2) // v1 (inside the skew window) + w2 (new)
      expect(cacheHas('widget', 'w1')).toBe(true)
      expect(cacheHas('library', 'w1:v1')).toBe(true)
      expect(cacheHas('widget', 'w2')).toBe(true)
      // One delta query, not the three parallel full streams.
      expect(selectCount).toBe(1)
    })

    it('keeps a local edit made while the snapshot delta is in flight', async () => {
      serverRows.push(rec('widget', 'w1', { widgetId: 'w1' }, t(1)))
      await hydrateFromCloud()
      await reload()

      let release!: () => void
      selectGate = new Promise<void>((resolve) => {
        release = resolve
      })
      const hydrating = hydrateFromCloud()
      await vi.waitUntil(() => selectCount > 0)
      cacheSet('widget', 'w-local', { widgetId: 'w-local', v: 'local' })
      release()
      await hydrating

      expect(cacheHas('widget', 'w1')).toBe(true)
      expect(cacheHas('widget', 'w-local')).toBe(true)

      // The next boot reads the device snapshot. The edit is not on the server, so it
      // survives only if the delta-window mutation was written into the snapshot.
      await reload()
      await hydrateFromCloud()
      expect(cacheHas('widget', 'w1')).toBe(true)
      expect(cacheHas('widget', 'w-local')).toBe(true)
    })

    it('applies a deletion that happened while the app was closed', async () => {
      serverRows.push(rec('widget', 'w1', { widgetId: 'w1' }, t(1)))
      serverRows.push(rec('widget', 'w2', { widgetId: 'w2' }, t(2)))
      await hydrateFromCloud()
      await reload()

      const gone = serverRows.find((r) => r.doc_id === 'w1')!
      gone.deleted = true
      gone.data = null
      gone.updated_at = t(700)
      await hydrateFromCloud()

      expect(cacheHas('widget', 'w1')).toBe(false)
      expect(cacheHas('widget', 'w2')).toBe(true)
    })

    describe('live-only full pull', () => {
      /** An account that is mostly tombstones — pruned samples, deleted widgets — as a long-lived one is. */
      function seedMostlyTombstones(live: number, dead: number) {
        for (let i = 0; i < live; i++) {
          serverRows.push(rec('library', `w1:live-${i}`, { widgetId: 'w1', key: `live-${i}`, i }, new Date(BASE - (400 - i) * 3_600_000).toISOString()))
        }
        for (let i = 0; i < dead; i++) {
          const r = rec('library', `w1:dead-${i}`, null, new Date(BASE - (900 - i) * 1_000_000).toISOString())
          r.deleted = true
          serverRows.push(r)
        }
      }

      it('does not download the tombstones a fresh cache would throw away', async () => {
        seedMostlyTombstones(300, 2400)
        const stats = await hydrateFromCloud()
        expect(stats.rows).toBe(300)
        expect(cacheHas('library', 'w1:live-0')).toBe(true)
        expect(cacheHas('library', 'w1:dead-0')).toBe(false)
        // Probes and the catch-up window may carry a handful; the 2,400 stay on the server.
        expect(tombstonesSent).toBeLessThan(40)
      })

      it('a doc deleted WHILE the scan ran does not survive as the stale live copy it read', async () => {
        seedMostlyTombstones(40, 10)
        serverRows.push(rec('widget', 'w-victim', { widgetId: 'w-victim' }, new Date(BASE - 5_000_000).toISOString()))
        let raced = false
        // The catch-up read is the one unfiltered select with a lower bound: by then every
        // scan page has already been answered, so the victim's live copy is in hand.
        beforeSelect = (info) => {
          if (raced || !info.gt || info.live) return
          raced = true
          const victim = serverRows.find((r) => r.doc_id === 'w-victim')!
          victim.deleted = true
          victim.data = null
          victim.updated_at = new Date(BASE + 10_000).toISOString()
          serverRows.push(rec('widget', 'w-born-late', { widgetId: 'w-born-late' }, new Date(BASE + 11_000).toISOString()))
        }
        await hydrateFromCloud()
        expect(raced).toBe(true)
        expect(cacheHas('widget', 'w-victim')).toBe(false)
        expect(cacheHas('widget', 'w-born-late')).toBe(true)
      })

      it('leaves the watermark at the newest row of ANY kind, so the feed resumes from the right place', async () => {
        seedMostlyTombstones(20, 5)
        const newestTombstone = serverRows.find((r) => r.doc_id === 'w1:dead-4')!
        newestTombstone.updated_at = new Date(BASE + 500_000).toISOString()
        await hydrateFromCloud()
        expect(watermark() >= newestTombstone.updated_at).toBe(true)
      })

      it('boots an empty account without a catch-up read', async () => {
        const stats = await hydrateFromCloud()
        expect(stats.rows).toBe(0)
        // One stream (the lazy widget collections are not pulled), two one-row probes — and nothing after them.
        expect(selectCount).toBe(2)
      })

      it('a failed catch-up falls back to the unfiltered scan and still loses nothing', async () => {
        seedMostlyTombstones(60, 30)
        // Fail every catch-up attempt (unfiltered, lower-bounded): the boot retries once and
        // then the stream must take the serial path rather than keep a half-known cache.
        beforeSelect = (info) => {
          if (info.gt && !info.live && failSelects === 0 && info.limit !== 1) failSelects = 2
        }
        const stats = await hydrateFromCloud()
        expect(stats.rows).toBe(60)
        expect(cacheHas('library', 'w1:live-59')).toBe(true)
      })
    })

    it('cold-boots a large spread-out account through the sharded pull, losing nothing', async () => {
      // Far more rows than one page (PAGE_SIZE 500) so the scan has to split, spread over
      // weeks so there is a span to cut, with timestamp ties thrown in.
      const N = 3200
      const colOf = (i: number) => ['widget', 'screen-lib', 'link', 'library'][i % 4]!
      for (let i = 0; i < N; i++) {
        const ts = new Date(BASE + ((i * 7) % 40) * 86_400_000 + (i % 13) * 1000).toISOString()
        serverRows.push(rec(colOf(i), `big-${i}`, { widgetId: `big-${i}`, i }, ts))
      }
      const stats = await hydrateFromCloud()
      expect(stats.rows).toBe(N)
      // The serial scan would be about ten requests; probes + slices + splits is more, concurrently.
      expect(selectCount).toBeGreaterThan(12)
      for (const i of [0, 1, 2, 3, 1599, 3199]) {
        expect(cacheHas(colOf(i) as DocRow['collection'], `big-${i}`)).toBe(true)
      }
    })

    it('still loses nothing when dropped pages force the sharded scan to give up', async () => {
      const N = 1500
      for (let i = 0; i < N; i++) {
        const ts = new Date(BASE + (i % 30) * 86_400_000 + i).toISOString()
        serverRows.push(rec('library', `fb-${i}`, { widgetId: `fb-${i}` }, ts))
      }
      // Enough consecutive failures that some stream's probes exhaust their retry and the
      // serial scan has to take over.
      failSelects = 4
      const stats = await hydrateFromCloud()
      expect(stats.rows).toBe(N)
      expect(cacheHas('library', 'fb-0')).toBe(true)
      expect(cacheHas('library', `fb-${N - 1}`)).toBe(true)
    })

    it('retries one dropped page and still boots from the snapshot', async () => {
      serverRows.push(rec('widget', 'w1', { widgetId: 'w1' }, t(1)))
      await hydrateFromCloud()
      await reload()

      serverRows.push(rec('widget', 'w2', { widgetId: 'w2' }, t(600)))
      failSelects = 1
      vi.useFakeTimers()
      const pending = hydrateFromCloud()
      await vi.advanceTimersByTimeAsync(1_000)
      const stats = await pending

      expect(stats.offline).toBeUndefined()
      expect(stats.delta).toBeGreaterThan(0)
      expect(cacheHas('widget', 'w1')).toBe(true)
      expect(cacheHas('widget', 'w2')).toBe(true)
    })

    it('falls back to the full pull when the delta keeps failing', async () => {
      serverRows.push(rec('widget', 'w1', { widgetId: 'w1' }, t(1)))
      await hydrateFromCloud()
      await reload()

      serverRows.push(rec('widget', 'w2', { widgetId: 'w2' }, t(600)))
      // Every retry of the delta misses; the full pull then answers.
      failSelects = BOOT_PAGE_ATTEMPTS
      vi.useFakeTimers()
      const pending = hydrateFromCloud()
      await vi.advanceTimersByTimeAsync(1_000)
      const stats = await pending

      expect(stats.delta).toBeUndefined()
      expect(stats.offline).toBeUndefined()
      expect(cacheHas('widget', 'w1')).toBe(true)
      expect(cacheHas('widget', 'w2')).toBe(true)
    })

    it('keeps a local edit when the snapshot delta fails and the full pull takes over', async () => {
      serverRows.push(rec('widget', 'w1', { widgetId: 'w1' }, t(1)))
      await hydrateFromCloud()
      await reload()

      serverRows.push(rec('widget', 'w2', { widgetId: 'w2' }, t(600)))
      failSelects = BOOT_PAGE_ATTEMPTS
      let release!: () => void
      selectGate = new Promise<void>((resolve) => {
        release = resolve
      })
      const hydrating = hydrateFromCloud()
      await vi.waitUntil(() => selectCount > 0)
      // Landed while the delta was in flight: not on the server, and not in the snapshot yet.
      cacheSet('widget', 'w-local', { widgetId: 'w-local', v: 'local' })
      cacheDelete('widget', 'w1')
      release()
      const stats = await hydrating

      expect(stats.delta).toBeUndefined()
      expect(stats.offline).toBeUndefined()
      expect(cacheHas('widget', 'w-local')).toBe(true)
      expect(cacheGet('widget', 'w-local')).toEqual({ widgetId: 'w-local', v: 'local' })
      // The full pull still has w1. The local delete must win over that row.
      expect(cacheHas('widget', 'w1')).toBe(false)
      expect(cacheHas('widget', 'w2')).toBe(true)

      await reload()
      await hydrateFromCloud()
      expect(cacheHas('widget', 'w-local')).toBe(true)
      expect(cacheHas('widget', 'w1')).toBe(false)
      expect(cacheHas('widget', 'w2')).toBe(true)
    })

    it('opens the device snapshot when the cloud never answers', async () => {
      serverRows.push(rec('widget', 'w1', { widgetId: 'w1' }, t(1)))
      await hydrateFromCloud()
      await reload()

      serverRows.push(rec('widget', 'w2', { widgetId: 'w2' }, t(600)))
      failSelects = 50
      vi.useFakeTimers()
      const pending = hydrateFromCloud()
      // Delta retry, then the three full-pull streams each retry once.
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.advanceTimersByTimeAsync(1_000)
      const stats = await pending

      expect(stats.offline).toBe(true)
      expect(cacheHas('widget', 'w1')).toBe(true)
      // w2 never arrived — the feed's own retry is what picks it up later.
      expect(cacheHas('widget', 'w2')).toBe(false)
    })

    it('still fails the boot when there is no snapshot and the cloud is down', async () => {
      failSelects = 50
      vi.useFakeTimers()
      const pending = hydrateFromCloud()
      const failed = expect(pending).rejects.toThrow(/cloud hydration failed/)
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.advanceTimersByTimeAsync(1_000)
      await failed
    })

    it('does not seed the snapshot with the deferred collections', async () => {
      serverRows.push(rec('widget', 'w1', { widgetId: 'w1' }, t(1)))
      serverRows.push(rec('usage', 'u1', { id: 'u1' }, t(2)))
      await hydrateFromCloud()
      await hydrateDeferredCollections()
      await reload()

      await hydrateFromCloud()
      // Back only via the deferred pull, never from the device.
      expect(cacheHas('usage', 'u1')).toBe(false)
    })
  })

  it('leaves widget versions and chats out of the boot (they load per widget)', async () => {
    serverRows.push(rec('widget', 'w1', { widgetId: 'w1', activeVersionId: 'v2' }, t(1)))
    serverRows.push(rec('widget-version', 'w1:v1', { widgetId: 'w1', version: { id: 'v1', code: 'old' } }, t(2)))
    serverRows.push(rec('widget-version', 'w1:v2', { widgetId: 'w1', version: { id: 'v2', code: 'live' } }, t(3)))
    serverRows.push(rec('widget-chat', 'w1:m1', { widgetId: 'w1', seq: 0, message: { id: 'm1' } }, t(4)))
    serverRows.push(rec('thumbnail', 'w1', { id: 'w1', dataUrl: 'data:image/jpeg;base64,x' }, t(5)))

    await hydrateFromCloud()

    // Versions, chat and data are not part of the boot: they load per widget (~/sync/residency).
    expect(cacheHas('widget-version', 'w1:v2')).toBe(false)
    expect(cacheHas('widget-version', 'w1:v1')).toBe(false)
    expect(cacheHas('widget-chat', 'w1:m1')).toBe(false)
    expect(cacheHas('thumbnail', 'w1')).toBe(false)
  })

  it('only runs once per account', async () => {
    serverRows.push(rec('usage', 'u1', { id: 'u1' }, t(1)))
    await hydrateFromCloud()
    const before = selectCount
    await hydrateDeferredCollections()
    const afterFirst = selectCount
    await hydrateDeferredCollections()
    expect(selectCount).toBe(afterFirst)
    expect(afterFirst).toBeGreaterThan(before)
  })

  it('retries a failed deferred pull instead of leaving the surfaces empty', async () => {
    serverRows.push(rec('usage', 'u1', { id: 'u1' }, t(1)))
    await hydrateFromCloud()
    startDocFeed(USER) // the uid guard reads the feed's account
    failSelects = 1
    vi.useFakeTimers()

    const done = hydrateDeferredCollections()
    await vi.advanceTimersByTimeAsync(3_000)
    await done

    expect(cacheHas('usage', 'u1')).toBe(true)
  })
})

describe('delta pull', () => {
  /** Boot the feed and flip it live (the stub channel does nothing on its own). */
  function goLive(): StubChannel {
    startDocFeed(USER)
    const ch = channels.at(-1)!
    ch.emit('SUBSCRIBED')
    return ch
  }

  // Regression (P0): the pull applied each 500-row page as it arrived. A tree doc
  // landing in an earlier page than a screen it references handed the adopter a
  // blob MISSING that screen; useDashboards' debounced persist then diffed and
  // wrote the screen-less tree back to the cloud — permanently orphaning the
  // screen on every device. The pull must buffer and apply ONCE.
  it('a multi-page pull fans out once, with the cache complete (tree never precedes its screens)', async () => {
    await hydrateFromCloud() // empty account — watermark blank

    // The layout mirror write is the observable fan-out for the legacy layout collections.
    // (It used to be the workspaces ADOPTER, but legacy rows are deliberately no longer
    // adopted into the live canvas — public.workspace_layouts is the authoritative home,
    // and adopting pre-cutover rows let a stale blob reset the layout account-wide. The
    // property under test here is unchanged: a multi-page pull applies as ONE batch, so a
    // tree doc never fans out before the screens it references.)
    const mirrorWrites: string[] = []
    const setItem = localStorage.setItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k === WORKSPACES_KEY) mirrorWrites.push(v)
      setItem(k, v)
    })

    // Page 1: the tree (earliest timestamp) + filler; page 2: the screen it references.
    serverRows.push(
      rec('workspaces', 'tree', {
        schemaVersion: 1,
        workspaces: [{ id: 'ws1', name: 'W', dashboardIds: ['s-late'] }]
      }, t(1))
    )
    for (let i = 0; i < 520; i++) {
      serverRows.push(rec('state', `st${String(i).padStart(3, '0')}`, { n: i }, t(2 + i)))
    }
    serverRows.push(rec('screen', 's-late', { id: 's-late', name: 'Late', widgets: [] }, t(600)))

    goLive()
    await vi.waitFor(() => {
      expect(mirrorWrites.length).toBeGreaterThan(0)
    })

    // ONE fan-out for the whole pull, and it already contains the page-2 screen.
    expect(mirrorWrites).toHaveLength(1)
    const blob = JSON.parse(mirrorWrites[0]!) as { workspaces: { dashboards: { id: string }[] }[] }
    expect(blob.workspaces[0]!.dashboards.map((d) => d.id)).toEqual(['s-late'])
    expect(cacheHas('screen', 's-late')).toBe(true)
    expect(cacheGetAll('state')).toHaveLength(520)
    spy.mockRestore()
  })

  // Regression: deltaPull returned the in-flight promise, so an event whose
  // coalesce timer fired while a pull's query was already executing was coalesced
  // into NOTHING — the row it announced only arrived with the next unrelated event.
  it('an event during an in-flight pull triggers a trailing re-run', async () => {
    await hydrateFromCloud()
    const ch = goLive()
    expect(feedStatus().value).toBe('live')
    await new Promise((r) => setTimeout(r, 50)) // let the SUBSCRIBED boot pull settle
    const selectsAfterLive = selectCount

    // Block the next pull's response; its result snapshot is already empty.
    let release!: () => void
    selectGate = new Promise<void>((r) => (release = r))
    ch.handler?.({ new: { origin: 'peer:1', updated_at: t(2) } }) // → schedulePull (150ms)
    await vi.waitFor(() => expect(selectCount).toBe(selectsAfterLive + 1)) // pull #1 on the wire

    // A second event lands while pull #1 is still in flight.
    ch.handler?.({ new: { origin: 'peer:1', updated_at: t(5) } })
    await new Promise((r) => setTimeout(r, 200)) // its coalesce timer fires into the in-flight pull

    // The row the second event announced (committed after pull #1's query ran).
    serverRows.push(rec('widget', 'w-late', { widgetId: 'w-late' }, t(5)))
    release()

    await vi.waitFor(() => {
      expect(cacheHas('widget', 'w-late')).toBe(true) // the trailing re-run picked it up
    })
    expect(selectCount).toBeGreaterThanOrEqual(selectsAfterLive + 2)
  })

  // updated_at is transaction-START time: a slow-committing write can appear BELOW
  // a watermark a faster concurrent write already advanced. The pull looks 30s back.
  it('pulls rows stamped below the watermark but inside the skew window', async () => {
    serverRows.push(rec('widget', 'w-base', { widgetId: 'w-base' }, t(100)))
    await hydrateFromCloud()
    expect(watermark()).toBe(t(100))

    // A peer's transaction that STARTED at t(90) but committed after our hydration.
    serverRows.push(rec('widget', 'w-slow', { widgetId: 'w-slow' }, t(90)))

    goLive()
    await vi.waitFor(() => {
      expect(cacheHas('widget', 'w-slow')).toBe(true)
    })
    expect(watermark()).toBe(t(100)) // never regressed by the older row
  })
})

describe('channel resubscribe', () => {
  // Regression: realtime-js delivers a final CLOSED to the callback of the channel
  // removeChannel just unsubscribed. Without a generation guard that CLOSED
  // re-entered scheduleResubscribe — killing the healthy replacement channel every
  // ~2s forever (live/offline flicker + a teardown+pull cycle for the tab's life).
  it("the removed channel's late CLOSED does not restart the resubscribe loop", async () => {
    vi.useFakeTimers()
    startDocFeed(USER)
    expect(channels).toHaveLength(1)
    const ch1 = channels[0]!

    ch1.emit('SUBSCRIBED')
    await vi.advanceTimersByTimeAsync(0)
    expect(feedStatus().value).toBe('live')

    // A transient error → resubscribe scheduled (first delay: 2s).
    ch1.emit('CHANNEL_ERROR')
    expect(feedStatus().value).toBe('offline')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(removedChannels).toContain(ch1)
    expect(channels).toHaveLength(2)
    const ch2 = channels[1]!

    // What realtime-js does to the channel we just removed…
    ch1.emit('CLOSED')
    // …and the replacement comes up healthy.
    ch2.emit('SUBSCRIBED')
    await vi.advanceTimersByTimeAsync(0)
    expect(feedStatus().value).toBe('live')

    // No further teardown cycles: the late CLOSED was ignored by the generation guard.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(channels).toHaveLength(2)
    expect(removedChannels).toEqual([ch1])
    expect(feedStatus().value).toBe('live')
  })
})

describe('applyRemoteRows input contract', () => {
  it('applies plain DocRow arrays (sanity for the stubs above)', () => {
    const row: DocRow = {
      collection: 'widget',
      docId: 'w-sane',
      data: { widgetId: 'w-sane' },
      deleted: false,
      origin: 'peer:1',
      updatedAt: t(1)
    }
    applyRemoteRows([row])
    expect(cacheHas('widget', 'w-sane')).toBe(true)
  })
})

describe('pull failure recovery + wake', () => {
  // A dropped request must not strand the row its event announced: on a quiet
  // account no further event would ever come along to re-trigger the pull.
  it('a failed delta pull retries with backoff instead of stranding the announced row', async () => {
    await hydrateFromCloud()
    startDocFeed(USER)
    const ch = channels.at(-1)!
    ch.emit('SUBSCRIBED')
    await new Promise((r) => setTimeout(r, 50)) // let the boot pull settle

    serverRows.push(rec('widget', 'w-dropped', { widgetId: 'w-dropped' }, t(10)))
    failSelects = 1 // the pull this event schedules dies on the wire
    ch.handler?.({ new: { origin: 'peer:1', updated_at: t(10) } })

    await new Promise((r) => setTimeout(r, 300)) // coalesce window + the failed pull
    expect(cacheHas('widget', 'w-dropped')).toBe(false)

    // First backoff step (2s) re-pulls and lands the row.
    await vi.waitFor(() => expect(cacheHas('widget', 'w-dropped')).toBe(true), { timeout: 5_000 })
  })

  // The mobile thaw: the socket died silently, no event will ever arrive — waking
  // must pull what changed and rejoin, not wait for a heartbeat timeout.
  it('wake pulls what the account wrote while the device slept', async () => {
    await hydrateFromCloud()
    startDocFeed(USER)
    channels.at(-1)!.emit('SUBSCRIBED')
    await new Promise((r) => setTimeout(r, 50))

    serverRows.push(rec('widget', 'w-asleep', { widgetId: 'w-asleep' }, t(20)))
    triggerWake()

    await vi.waitFor(() => expect(cacheHas('widget', 'w-asleep')).toBe(true))
  })
})
