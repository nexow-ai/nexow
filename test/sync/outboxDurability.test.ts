// @vitest-environment happy-dom
//
// Two ways a cloud write used to be lost without anyone noticing.
//
// A. STRANDED TAIL. A tier timer that fired while a flush was already in flight was handed
//    that flush's promise; the flush had cut its snapshot before the late writes arrived, and
//    nothing re-armed afterwards. A burst of writes (seeding ~100 example widgets) lost its
//    tail if the app closed before some unrelated enqueue started another flush.
//
// B. A JOURNAL THAT WAS NOT THERE. The crash journal is one localStorage string (~5 MB cap)
//    holding whole code trees. A bulk save overflowed it, the error was swallowed, and there
//    was no recovery at all. It now spills to IndexedDB and replays from there.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setSyncSession } from '~/sync/session'
import {
  enqueueDoc,
  flushOutbox,
  flushOutboxUntilEmpty,
  outboxJournalHealth,
  pendingWrites,
  replayOverflowJournal,
  __resetOutbox
} from '~/sync/outbox'
import { __resetDocCache, cacheGet } from '~/sync/cache'
import { applyRemoteRows } from '~/sync/replicator'
import { clearOverflow, loadOverflow, saveOverflow, __resetOverflow } from '~/sync/journalOverflow'

const USER = 'user-a'
const JOURNAL_KEY = 'nexow-sync-outbox'

const sent: string[] = []
let gate: Promise<void> | null = null
const client = {
  auth: {
    getSession: async () => ({
      data: { session: { user: { id: USER }, access_token: 'a', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600 } },
      error: null
    }),
    refreshSession: async () => ({ data: { session: null }, error: null })
  },
  from: () => ({
    upsert: async (rows: { doc_id: string }[]) => {
      if (gate) await gate
      for (const r of rows) sent.push(r.doc_id)
      return { error: null }
    }
  })
} as unknown as SupabaseClient

// Real timers by default: fake-indexeddb schedules with setImmediate, which vitest's fake
// timers also replace, so any IndexedDB call would never complete under them. Only the
// timer-driven tests in (A) opt in to fake timers.
beforeEach(async () => {
  vi.useRealTimers()
  sent.length = 0
  gate = null
  __resetOverflow()
  await clearOverflow()
  setSyncSession(client, ref({ sub: USER }))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  __resetOutbox()
  __resetDocCache()
})

describe('A. writes enqueued during a flush are not stranded', () => {
  beforeEach(() => { vi.useFakeTimers() })

  it('flushes a write whose tier timer fired while an earlier flush was in flight', async () => {
    let release!: () => void
    gate = new Promise<void>((r) => { release = r })
    enqueueDoc('widget', 'w1', { head: true })
    await vi.advanceTimersByTimeAsync(1_100) // the widget tier fires; flush #1 blocks on the gate
    enqueueDoc('widget-chat', 'w1:m1', { text: 'late' }) // arrives while flush #1 is in flight
    await vi.advanceTimersByTimeAsync(1_000) // its own tier timer fires and joins the in-flight flush
    gate = null
    release()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sent).toContain('w1:m1')
    expect(pendingWrites()).toBe(0)
  })

  it('flushOutboxUntilEmpty sends everything, including writes queued mid-flight', async () => {
    let release!: () => void
    gate = new Promise<void>((r) => { release = r })
    enqueueDoc('widget', 'a', { n: 1 })
    const done = flushOutboxUntilEmpty()
    await vi.advanceTimersByTimeAsync(0)
    enqueueDoc('widget', 'b', { n: 2 })
    enqueueDoc('widget-version', 'a:v1', { code: 'x' })
    gate = null
    release()
    await expect(done).resolves.toBe(true)
    expect(sent.sort()).toEqual(['a', 'a:v1', 'b'])
    expect(pendingWrites()).toBe(0)
  })

  it('does not spin when there is no live session', async () => {
    const original = client.auth.getSession
    client.auth.getSession = (async () => ({ data: { session: null }, error: null })) as never
    enqueueDoc('widget', 'w', { n: 1 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
    client.auth.getSession = original
    expect(await flushOutbox()).toBe(true)
  })
})

describe('B. a journal that does not fit localStorage still survives the tab', () => {
  /** Reproduce the ~5 MB cap with a tiny one so the test stays fast. */
  function capLocalStorage(maxChars: number) {
    // On the instance, not the prototype: after fake timers ran, happy-dom's instance is what
    // the outbox calls.
    const real = localStorage.setItem.bind(localStorage)
    vi.spyOn(localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (key === JOURNAL_KEY && value.length > maxChars) throw new DOMException('quota', 'QuotaExceededError')
      return real(key, value)
    })
  }

  it('spills to IndexedDB, reports it, and replays after a simulated kill', async () => {
    capLocalStorage(500)
    const big = { code: 'x'.repeat(2_000) }
    enqueueDoc('widget-version', 'w1:v1', big)
    enqueueDoc('widget', 'w1', { head: true })
    await Promise.resolve() // the journal rewrite is a microtask
    expect(outboxJournalHealth().value).toBe('overflow')
    await vi.waitFor(async () => expect((await loadOverflow()).length).toBe(2), { timeout: 2000 })

    // the tab dies before any flush: memory and localStorage are gone, the IndexedDB rows are
    // not. (__resetOutbox runs an ordinary teardown that also empties the overflow store, which a
    // real kill never gets to do, so put back what was on disk at the moment of death.)
    type Row = { userId: string, collection: string, docId: string }
    const onDisk = await loadOverflow<Row>()
    __resetOutbox()
    __resetDocCache()
    await saveOverflow(onDisk, (w: Row) => `${w.userId}\0${w.collection}\0${w.docId}`)
    expect(pendingWrites()).toBe(0)
    expect(await replayOverflowJournal(USER)).toBe(2)
    expect(pendingWrites()).toBe(2)
    expect(cacheGet('widget-version', 'w1:v1')).toEqual(big)
  })

  it('empties the overflow journal once the writes are acknowledged', async () => {
    capLocalStorage(500)
    enqueueDoc('widget-version', 'w1:v1', { code: 'y'.repeat(2_000) })
    await Promise.resolve()
    await vi.waitFor(async () => expect((await loadOverflow()).length).toBe(1), { timeout: 2000 })
    await flushOutboxUntilEmpty()
    await vi.waitFor(async () => expect(await loadOverflow()).toEqual([]), { timeout: 2000 })
    expect(outboxJournalHealth().value).toBe('ok')
  })
})

describe('C. a remote row skipped behind a local write is remembered across a tab kill', () => {
  it('writes the parked doc id to disk so the next boot re-reads it', () => {
    enqueueDoc('state', 'widget-1', { local: true }) // a whole write is pending for this doc
    applyRemoteRows([{
      collection: 'state', docId: 'widget-1', deleted: false, origin: 'other-device',
      updatedAt: '2026-07-14T00:00:05.000Z', data: { remote: true }
    }] as never)
    const saved = JSON.parse(localStorage.getItem('nexow-sync-deferred') ?? 'null')
    expect(saved).toEqual({ uid: USER, keys: ['state\0widget-1'] })
    expect(cacheGet('state', 'widget-1')).toEqual({ local: true }) // the local write still wins until it lands
  })
})
