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
  hydrateFromCloud,
  registerCollectionApplier,
  startDocFeed,
  stopDocFeed,
  DEFERRED_HYDRATION_COLLECTIONS,
  __resetReplicator
} from '~/sync/replicator'
import { cacheGetAll, cacheHas, watermark, __resetDocCache } from '~/sync/cache'
import { __resetOutbox } from '~/sync/outbox'
import { setSyncSession } from '~/sync/session'
import { setStorageMode } from '~/sync/mode'
import { __resetLocalMirror, WORKSPACES_KEY } from '~/sync/localMirror'
import { triggerWake, __resetWake } from '~/sync/wake'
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

function makeQuery() {
  let gtVal: string | null = null
  let gteVal: string | null = null
  let lim: number | null = null
  let onlyCollections: string[] | null = null
  let exceptCollections: string[] | null = null
  let onlyDocIds: string[] | null = null
  let eqCollection: string | null = null
  const q = {
    select: () => q,
    eq: (col: string, v: unknown) => {
      if (col === 'collection') eqCollection = String(v)
      return q
    },
    order: () => q,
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
        if (eqCollection != null) rows = rows.filter((r) => r.collection === eqCollection)
        if (onlyDocIds) rows = rows.filter((r) => onlyDocIds!.includes(r.doc_id))
        if (onlyCollections) rows = rows.filter((r) => onlyCollections!.includes(r.collection))
        if (exceptCollections) rows = rows.filter((r) => !exceptCollections!.includes(r.collection))
        rows.sort((a, b) =>
          a.updated_at < b.updated_at ? -1 : a.updated_at > b.updated_at ? 1
            : a.collection < b.collection ? -1 : a.collection > b.collection ? 1
              : a.doc_id < b.doc_id ? -1 : a.doc_id > b.doc_id ? 1 : 0
        )
        if (lim != null) rows = rows.slice(0, lim)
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

  // The account's biggest payload is its widget history — every build of every widget,
  // forever. The first frame needs ONE version per widget: the one it is about to run.
  it('boots with each widget\'s ACTIVE version only, and the rest arrive behind it', async () => {
    serverRows.push(rec('widget', 'w1', { widgetId: 'w1', activeVersionId: 'v2' }, t(1)))
    serverRows.push(rec('widget-version', 'w1:v1', { widgetId: 'w1', version: { id: 'v1', code: 'old' } }, t(2)))
    serverRows.push(rec('widget-version', 'w1:v2', { widgetId: 'w1', version: { id: 'v2', code: 'live' } }, t(3)))
    serverRows.push(rec('widget-chat', 'w1:m1', { widgetId: 'w1', seq: 0, message: { id: 'm1' } }, t(4)))

    await hydrateFromCloud()

    // The running code is here...
    expect(cacheHas('widget-version', 'w1:v2')).toBe(true)
    // ...and nothing else is.
    expect(cacheHas('widget-version', 'w1:v1')).toBe(false)
    expect(cacheHas('widget-chat', 'w1:m1')).toBe(false)

    await hydrateDeferredCollections()

    expect(cacheHas('widget-version', 'w1:v1')).toBe(true)
    expect(cacheHas('widget-chat', 'w1:m1')).toBe(true)
  })

  it('skips the targeted fetch for a legacy head that still carries its versions inline', async () => {
    serverRows.push(
      rec('widget', 'w1', { widgetId: 'w1', activeVersionId: 'v1', versions: [{ id: 'v1', code: 'inline' }] }, t(1))
    )
    await hydrateFromCloud()
    // One paged select for the bulk pull; no by-id round trip, because the code is
    // already on the head.
    expect(selectCount).toBe(1)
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
