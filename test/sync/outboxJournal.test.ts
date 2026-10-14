// @vitest-environment happy-dom
//
// The outbox's on-disk journal: the thing that makes a cloud write survive the tab.
//
// THE GAP IT CLOSES. Cloud mode was strictly LESS durable than privacy mode. A privacy
// write commits to IndexedDB before the call returns; a cloud write only entered an
// in-memory Map and then waited out a debounce tier (1s for widget records) with nothing
// on disk anywhere. Closing or killing the tab inside that window lost it outright — and
// the exit hook is a plain non-keepalive fetch from a document being discarded, which
// browsers routinely drop, so it was never a real guarantee. For the widget chat that
// meant a user's FIRST message could vanish, which is exactly the reported
// "I came back and the widget was gone".
//
// The journal is written synchronously at enqueue time, so even a hard kill leaves it
// behind, and hydrate replays it on the next boot.
//
// Runs in happy-dom because the journal IS localStorage (the main outbox suite is node,
// where the journal correctly no-ops).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setSyncSession } from '~/sync/session'
import {
  enqueueDoc,
  flushOutbox,
  hasPendingWrite,
  journalledWrites,
  onOutboxFlushed,
  pendingWrites,
  replayJournal,
  __resetOutbox
} from '~/sync/outbox'
import { cacheGet, __resetDocCache } from '~/sync/cache'

const USER = 'journal-user'
const JOURNAL_KEY = 'nexow-sync-outbox'

let upsertOk = true
const upserted: Record<string, unknown>[][] = []

const client = {
  auth: {
    getSession: async () => ({
      data: {
        session: {
          user: { id: USER },
          access_token: 'a',
          refresh_token: 'r',
          expires_at: Math.floor(Date.now() / 1000) + 3600
        }
      },
      error: null
    })
  },
  from: () => ({
    upsert: async (rows: Record<string, unknown>[]) => {
      upserted.push(rows)
      return upsertOk ? { error: null } : { error: { message: 'offline' } }
    }
  })
} as unknown as SupabaseClient

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  __resetDocCache()
  __resetOutbox()
  upsertOk = true
  upserted.length = 0
  setSyncSession(client, ref({ sub: USER }))
})

afterEach(() => {
  vi.useRealTimers()
})

/** The journal is rewritten in a microtask (one rewrite per burst of enqueues). */
const journalSettled = (): Promise<void> => Promise.resolve()

describe('the outbox journal', () => {
  it('writes an authored write to disk by the end of the turn, before any flush', async () => {
    enqueueDoc('widget', 'w1', { widgetId: 'w1', chat: [{ id: 'm1', role: 'user', content: 'hi' }] })
    await journalSettled()

    // No timers advanced, no flush — and it is already durable.
    expect(upserted).toEqual([])
    expect(journalledWrites()).toBe(1)
    const rows = JSON.parse(localStorage.getItem(JOURNAL_KEY)!)
    expect(rows[0]).toMatchObject({ collection: 'widget', docId: 'w1', userId: USER })
  })

  it('does NOT journal the telemetry tiers', async () => {
    // Re-serializing base64 thumbnails and ctx.state blobs several times a second, for
    // data nobody misses, would cost far more than it protects.
    enqueueDoc('thumbnail', 'w1', { id: 'w1', dataUrl: 'data:image/jpeg;base64,AAA' })
    enqueueDoc('state', 'w1', { ticker: 'BTC' })
    enqueueDoc('usage', 'u1', { id: 'u1' })
    await journalSettled()
    expect(journalledWrites()).toBe(0)
    expect(pendingWrites()).toBe(3)
  })

  it('clears journal entries once they are durable server-side', async () => {
    enqueueDoc('widget', 'w1', { widgetId: 'w1' })
    await journalSettled()
    expect(journalledWrites()).toBe(1)

    await flushOutbox()

    expect(upserted).toHaveLength(1)
    expect(journalledWrites()).toBe(0)
    expect(localStorage.getItem(JOURNAL_KEY)).toBeNull()
  })

  it('keeps the journal when the flush fails, so a retry (or the next boot) still has it', async () => {
    upsertOk = false
    enqueueDoc('widget', 'w1', { widgetId: 'w1' })
    await flushOutbox()

    expect(journalledWrites()).toBe(1)
    expect(hasPendingWrite('widget', 'w1')).toBe(true)
  })

  it('rewrites the journal once for a burst of writes, with every write in it', async () => {
    const setItem = vi.spyOn(localStorage, 'setItem')
    for (let i = 0; i < 25; i++) enqueueDoc('widget-data', `w1:k${i}`, { v: i })
    expect(setItem.mock.calls.filter(([k]) => k === JOURNAL_KEY)).toHaveLength(0)

    await journalSettled()

    expect(setItem.mock.calls.filter(([k]) => k === JOURNAL_KEY)).toHaveLength(1)
    expect(journalledWrites()).toBe(25)
    setItem.mockRestore()
  })

  it('does not rewrite again after a flush already settled the journal', async () => {
    enqueueDoc('widget', 'w1', { widgetId: 'w1' })
    await flushOutbox() // empties the queue and the journal synchronously
    await journalSettled()
    expect(localStorage.getItem(JOURNAL_KEY)).toBeNull()
  })

  describe('replay', () => {
    it('re-queues and re-applies writes a dead tab left behind', () => {
      // A previous session's leftovers.
      localStorage.setItem(
        JOURNAL_KEY,
        JSON.stringify([
          { collection: 'widget', docId: 'w-lost', data: { widgetId: 'w-lost', chat: [{ id: 'm1', role: 'user', content: 'my first message' }] }, userId: USER }
        ])
      )

      expect(replayJournal(USER)).toBe(1)

      // Queued for delivery...
      expect(hasPendingWrite('widget', 'w-lost')).toBe(true)
      // ...and optimistically visible again, exactly as the original enqueue left it.
      expect(cacheGet('widget', 'w-lost')).toMatchObject({ widgetId: 'w-lost' })
    })

    it('never replays another account\'s writes', () => {
      localStorage.setItem(
        JOURNAL_KEY,
        JSON.stringify([{ collection: 'widget', docId: 'w-other', data: { widgetId: 'w-other' }, userId: 'someone-else' }])
      )
      expect(replayJournal(USER)).toBe(0)
      expect(hasPendingWrite('widget', 'w-other')).toBe(false)
    })

    it('lets a newer in-memory write win over the replayed one', () => {
      enqueueDoc('widget', 'w1', { widgetId: 'w1', version: 'new' })
      // A stale journal entry for the SAME doc (e.g. from a previous session).
      localStorage.setItem(
        JOURNAL_KEY,
        JSON.stringify([{ collection: 'widget', docId: 'w1', data: { widgetId: 'w1', version: 'stale' }, userId: USER }])
      )

      expect(replayJournal(USER)).toBe(0)
      expect(cacheGet('widget', 'w1')).toMatchObject({ version: 'new' })
    })

    it('drops a corrupt journal instead of failing every boot on it', () => {
      localStorage.setItem(JOURNAL_KEY, '{not json')
      expect(replayJournal(USER)).toBe(0)
      expect(localStorage.getItem(JOURNAL_KEY)).toBeNull()
    })

    it('replayed writes actually reach the server on the next flush', async () => {
      localStorage.setItem(
        JOURNAL_KEY,
        JSON.stringify([{ collection: 'widget', docId: 'w-lost', data: { widgetId: 'w-lost' }, userId: USER }])
      )
      replayJournal(USER)
      await flushOutbox()

      expect(upserted).toHaveLength(1)
      expect(upserted[0]![0]).toMatchObject({ collection: 'widget', doc_id: 'w-lost' })
      expect(journalledWrites()).toBe(0)
    })
  })

  describe('flush listeners', () => {
    it('fire after a successful drain (this is how deferred remote rows get re-read)', async () => {
      let fired = 0
      const off = onOutboxFlushed(() => { fired++ })
      enqueueDoc('widget', 'w1', { widgetId: 'w1' })
      await flushOutbox()
      expect(fired).toBe(1)

      off()
      enqueueDoc('widget', 'w2', { widgetId: 'w2' })
      await flushOutbox()
      expect(fired).toBe(1)
    })

    it('do not fire when the flush failed — nothing became durable', async () => {
      let fired = 0
      onOutboxFlushed(() => { fired++ })
      upsertOk = false
      enqueueDoc('widget', 'w1', { widgetId: 'w1' })
      await flushOutbox()
      expect(fired).toBe(0)
    })

    it('a throwing listener cannot break the flush', async () => {
      onOutboxFlushed(() => { throw new Error('boom') })
      enqueueDoc('widget', 'w1', { widgetId: 'w1' })
      await expect(flushOutbox()).resolves.toBe(true)
    })
  })
})
