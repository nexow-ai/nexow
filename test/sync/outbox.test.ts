// @vitest-environment node
// outbox.ts — the write side of cloud mode, against a stubbed Supabase client wired
// in through setSyncSession (the same seam the app uses). Flushes are driven
// directly via flushOutbox() so the per-tier debounce timers stay out of the way;
// __resetOutbox() clears them between cases.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref, type Ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setSyncSession } from '~/sync/session'
import {
  classifyUpsertError,
  enqueueDoc,
  enqueueDocs,
  flushOutbox,
  flushWidgetOutbox,
  freezeOutbox,
  unfreezeOutbox,
  pendingWrites,
  hasPendingWrite,
  outboxStatus,
  outboxError,
  __resetOutbox
} from '~/sync/outbox'
import { cacheGet, cacheHas, __resetDocCache } from '~/sync/cache'

// ---- a minimal in-memory Supabase: live auth session + recorded upserts ----------

interface UpsertCall {
  table: string
  rows: Record<string, unknown>[]
  opts: unknown
}

const calls: UpsertCall[] = []
/** The account auth.getSession answers with (liveUid's source of truth). */
let sessionUid: string | null = 'user-a'
/** Swappable upsert behaviour; default succeeds. */
type UpsertResult = { error: { message: string; code?: string } | null; status?: number }
let upsertImpl: (rows: Record<string, unknown>[]) => Promise<UpsertResult> = async () => ({ error: null })

function liveSession() {
  return sessionUid
    ? {
        user: { id: sessionUid },
        access_token: 'a',
        refresh_token: 'r',
        // comfortably outside the 30s refresh skew → no refreshSession() detour
        expires_at: Math.floor(Date.now() / 1000) + 3600
      }
    : null
}

const client = {
  auth: {
    getSession: async () => ({ data: { session: liveSession() }, error: null }),
    refreshSession: async () => ({ data: { session: liveSession() }, error: null })
  },
  from: (table: string) => ({
    upsert: async (rows: Record<string, unknown>[], opts: unknown) => {
      calls.push({ table, rows, opts })
      return upsertImpl(rows)
    }
  })
} as unknown as SupabaseClient

/** uid() reads the JWT claims ref (sub) — enqueue stamps writes with this. */
const user: Ref<{ sub?: string; id?: string } | null> = ref({ sub: 'user-a' })

beforeEach(() => {
  calls.length = 0
  sessionUid = 'user-a'
  user.value = { sub: 'user-a' }
  upsertImpl = async () => ({ error: null })
  setSyncSession(client, user)
})

afterEach(() => {
  __resetOutbox()
  __resetDocCache()
})

describe('outbox', () => {
  it('shadows remote updates until an in-flight local write is acknowledged', async () => {
    let finish!: (result: UpsertResult) => void
    upsertImpl = () => new Promise(resolve => { finish = resolve })
    enqueueDoc('state', 'pending-widget', { draft: 'Keep my input' })
    const flushing = flushOutbox()
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(hasPendingWrite('state', 'pending-widget')).toBe(true)
    finish({ error: null })
    await expect(flushing).resolves.toBe(true)
    expect(hasPendingWrite('state', 'pending-widget')).toBe(false)
  })

  it('flushes only the target widget before a collaboration baseline, preserving other queues and literal legacy IDs', async () => {
    enqueueDoc('widget', 'w_1', { activeVersionId: 'v' })
    enqueueDoc('state', 'w_1', { widgetId: 'w_1', state: { todos: ['Mine'] } })
    enqueueDoc('widget-data', 'w_1:task', { value: 'Target' })
    enqueueDoc('widget-version', 'w_1:v', { code: 'CODE' })
    enqueueDoc('state', 'wX1', { state: { unrelated: true } })
    enqueueDoc('widget-data', 'w_1_extra:task', { value: 'Unrelated' })
    await expect(flushWidgetOutbox('w_1')).resolves.toBe(true)
    expect(calls.flatMap(call => call.rows.map(row => row.doc_id))).toEqual(['w_1', 'w_1', 'w_1:task', 'w_1:v'])
    expect(hasPendingWrite('state', 'wX1')).toBe(true)
    expect(hasPendingWrite('widget-data', 'w_1_extra:task')).toBe(true)
    await flushOutbox()
    expect(pendingWrites()).toBe(0)
  })

  it('refuses to start sharing when a target widget document was rejected without flushing another widget', async () => {
    enqueueDoc('state', 'target', { invalid: true })
    enqueueDoc('state', 'other', { keep: true })
    upsertImpl = async () => ({ error: { message: 'invalid target state', code: '23514' }, status: 400 })
    await expect(flushWidgetOutbox('target')).resolves.toBe(false)
    expect(calls.flatMap(call => call.rows.map(row => row.doc_id))).toEqual(['target'])
    expect(hasPendingWrite('state', 'other')).toBe(true)
  })

  it('never flushes a widget under a different live persistence owner', async () => {
    enqueueDoc('state', 'target', { keep: 'user-a' })
    sessionUid = 'user-b'
    await expect(flushWidgetOutbox('target', 'user-a')).resolves.toBe(false)
    expect(calls).toHaveLength(0)
    expect(hasPendingWrite('state', 'target')).toBe(true)
  })

  it('coalesces writes to the same doc — latest data wins, one row flushes', async () => {
    enqueueDoc('widget', 'w1', { rev: 1 })
    enqueueDoc('widget', 'w1', { rev: 2 })

    expect(pendingWrites()).toBe(1)
    expect(hasPendingWrite('widget', 'w1')).toBe(true)
    expect(outboxStatus().value).toBe('pending')
    // the optimistic cache apply already shows the newest write
    expect(cacheGet('widget', 'w1')).toEqual({ rev: 2 })

    await expect(flushOutbox()).resolves.toBe(true)

    expect(calls).toHaveLength(1)
    expect(calls[0]!.table).toBe('user_docs')
    expect(calls[0]!.opts).toEqual({ onConflict: 'user_id,collection,doc_id' })
    expect(calls[0]!.rows).toEqual([
      {
        user_id: 'user-a',
        collection: 'widget',
        doc_id: 'w1',
        data: { rev: 2 },
        deleted: false,
        origin: expect.stringMatching(/^.{1,8}:.+$/)
      }
    ])
    expect(pendingWrites()).toBe(0)
    expect(outboxStatus().value).toBe('idle')
  })

  it('null data flushes as a tombstone (deleted:true, data:null) and clears the cache', async () => {
    enqueueDoc('link', 'l1', { code: 'x' })
    await flushOutbox()
    expect(cacheHas('link', 'l1')).toBe(true)

    enqueueDoc('link', 'l1', null)
    expect(cacheHas('link', 'l1')).toBe(false) // optimistic delete

    await flushOutbox()
    const row = calls.at(-1)!.rows[0]!
    expect(row).toMatchObject({ collection: 'link', doc_id: 'l1', data: null, deleted: true })
  })

  it('drops writes stamped for a different account than the live session (switch guard)', async () => {
    enqueueDoc('widget', 'w1', { owner: 'A' }) // stamped user-a at enqueue
    expect(pendingWrites()).toBe(1)

    // an account switch lands between enqueue and flush
    sessionUid = 'user-b'
    user.value = { sub: 'user-b' }

    await expect(flushOutbox()).resolves.toBe(true)
    expect(calls).toHaveLength(0) // nothing delivered — A's state never touches B's rows
    expect(pendingWrites()).toBe(0) // and the stale writes are gone, not retried forever
    expect(outboxStatus().value).toBe('idle')
  })

  it('a multi-collection cascade under 50 rows lands in ONE upsert call (atomic batch)', async () => {
    // the widget-delete shape: record + link + state + thumbnail tombstones together
    enqueueDocs([
      { collection: 'widget', docId: 'w9', data: null },
      { collection: 'link', docId: 'l9', data: null },
      { collection: 'state', docId: 'w9', data: null },
      { collection: 'thumbnail', docId: 'w9', data: null }
    ])
    expect(pendingWrites()).toBe(4)

    await expect(flushOutbox()).resolves.toBe(true)

    expect(calls).toHaveLength(1)
    expect(calls[0]!.rows).toHaveLength(4)
    expect(calls[0]!.rows.every((r) => r.deleted === true && r.user_id === 'user-a')).toBe(true)
  })

  it('re-queues failed batches and delivers on a later flush; a newer write beats the re-queued one', async () => {
    // 1) plain failure → rows survive
    upsertImpl = async () => ({ error: { message: 'network down' } })
    enqueueDoc('widget', 'w1', { rev: 1 })
    await expect(flushOutbox()).resolves.toBe(false)
    expect(outboxStatus().value).toBe('offline')
    expect(outboxError().value).toBe('network down')
    expect(pendingWrites()).toBe(1)

    // 2) a write enqueued DURING the failing flush must not be clobbered by the re-queue
    let release!: (v: { error: { message: string } | null }) => void
    let started!: () => void
    const upsertReached = new Promise<void>((r) => {
      started = r
    })
    upsertImpl = () => {
      started()
      return new Promise((r) => {
        release = r
      })
    }
    const inFlight = flushOutbox()
    await upsertReached // the flush snapshotted {rev:1} and is on the wire
    enqueueDoc('widget', 'w1', { rev: 2 }) // newer local edit while in flight
    release({ error: { message: 'still down' } })
    await expect(inFlight).resolves.toBe(false)
    expect(pendingWrites()).toBe(1) // the newer write kept its slot

    // 3) recovery flush delivers the NEWEST data exactly once
    upsertImpl = async () => ({ error: null })
    calls.length = 0
    await expect(flushOutbox()).resolves.toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.rows).toEqual([expect.objectContaining({ doc_id: 'w1', data: { rev: 2 } })])
    expect(pendingWrites()).toBe(0)
    expect(outboxStatus().value).toBe('idle')
    expect(outboxError().value).toBeNull()
  })

  it('gates on liveUid: no recoverable session → offline, queue kept, nothing sent', async () => {
    enqueueDoc('settings', 'nexow-locale', { v: 'es' })
    sessionUid = null // getSession answers with no session (expired beyond refresh)

    await expect(flushOutbox()).resolves.toBe(false)
    expect(calls).toHaveLength(0)
    expect(outboxStatus().value).toBe('offline')
    expect(pendingWrites()).toBe(1) // a later flush after re-auth delivers (or drops) it

    // re-auth as the same account → the queued write drains
    sessionUid = 'user-a'
    await expect(flushOutbox()).resolves.toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.rows[0]).toMatchObject({ doc_id: 'nexow-locale', data: { v: 'es' } })
  })

  it('enqueue is a signed-out no-op (fire-and-forget store writes must not throw)', () => {
    user.value = null
    expect(() => enqueueDoc('widget', 'w1', { rev: 1 })).not.toThrow()
    expect(pendingWrites()).toBe(0)
  })

  // Regression: the queue key separator must agree between enqueue and lookup. A
  // mismatch (space vs NUL) once made hasPendingWrite miss EVERY queued write,
  // silently disabling the replicator's pending-writes shadow — a realtime row
  // would then apply over a doc with a pending local edit during the debounce
  // window (typing loses to a remote echo).
  it('hasPendingWrite sees a freshly queued write (pending-writes shadow)', () => {
    enqueueDoc('widget', 'w1', { rev: 1 })
    expect(pendingWrites()).toBe(1)
    expect(hasPendingWrite('widget', 'w1')).toBe(true)
    expect(hasPendingWrite('widget', 'other')).toBe(false)
    expect(hasPendingWrite('link', 'w1')).toBe(false)
  })

  // Regression: scheduleFlush used a pure trailing debounce, re-armed on EVERY
  // enqueue — a widget persisting state every 1–2s (< the 3s tier) starved its
  // whole collection forever: no flush, unbounded loss window, status stuck.
  // The FIRST enqueue's deadline must stand.
  it('a continuously-writing doc cannot starve its tier — the first enqueue sets the deadline', async () => {
    vi.useFakeTimers()
    try {
      enqueueDoc('state', 'w-tick', { n: 1 }) // 'state' tier: 3000ms deadline at t=3000
      await vi.advanceTimersByTimeAsync(2000)
      enqueueDoc('state', 'w-tick', { n: 2 }) // old behavior: re-armed to t=5000
      await vi.advanceTimersByTimeAsync(1100) // t=3100 — just past the ORIGINAL deadline

      expect(calls).toHaveLength(1) // it flushed (coalesced to the newest data)
      expect(calls[0]!.rows).toEqual([expect.objectContaining({ doc_id: 'w-tick', data: { n: 2 } })])
      expect(pendingWrites()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  // The account-switch barrier: after the session becomes the target's, a late
  // persist debounce (widget state, thumbnail, appearance) would be stamped with
  // the TARGET's uid while carrying the OUTGOING account's data — the one shape the
  // cross-account flush guard cannot catch. Frozen, it enqueues nothing at all.
  it('freezeOutbox drops enqueues entirely until unfreezeOutbox', () => {
    freezeOutbox()
    enqueueDoc('widget', 'w1', { owner: 'A-data-under-B-uid' })
    expect(pendingWrites()).toBe(0)
    expect(cacheHas('widget', 'w1')).toBe(false) // not even an optimistic cache write

    unfreezeOutbox()
    enqueueDoc('widget', 'w1', { rev: 2 })
    expect(pendingWrites()).toBe(1)
  })

  // ---- a write the server refuses must not take the rest of the queue down with it --
  // 2026-11-06: one refused row made every later flush fail at the same batch, so a
  // device that had just added the examples never uploaded 39 of them, nor anything else
  // it wrote afterwards.

  const refuse = (bad: (row: Record<string, unknown>) => boolean, error: { message: string; code?: string }, status: number) =>
    async (rows: Record<string, unknown>[]): Promise<UpsertResult> => (rows.some(bad) ? { error, status } : { error: null, status: 201 })
  const landed = () => calls.filter((c) => c.rows.length && !c.rows.some((r) => r.doc_id === 'bad' || r.doc_id === 'slow'))
    .flatMap((c) => c.rows.map((r) => r.doc_id))

  it('a refused row is held without retrying; every other row in its batch lands', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    upsertImpl = refuse((r) => r.doc_id === 'bad', { message: 'unsupported Unicode escape sequence', code: '22P05' }, 400)
    for (const id of ['w1', 'w2', 'bad', 'w3', 'w4']) enqueueDoc('widget', id, { id })

    await expect(flushOutbox()).resolves.toBe(false)

    expect(new Set(landed())).toEqual(new Set(['w1', 'w2', 'w3', 'w4']))
    expect(pendingWrites()).toBe(1)
    expect(outboxStatus().value).toBe('offline')
    expect(hasPendingWrite('widget', 'bad')).toBe(true)
    expect(outboxError().value).toContain('widget bad')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('widget/bad'), '22P05', 'unsupported Unicode escape sequence')
    // the device keeps its own copy: only the cloud copy is missing
    expect(cacheGet('widget', 'bad')).toEqual({ id: 'bad' })
    log.mockRestore()
  })

  it('a refused row no longer blocks the batches queued after it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    upsertImpl = refuse((r) => r.doc_id === 'bad', { message: 'payload too large' }, 413)
    enqueueDoc('widget', 'bad', { big: true })
    for (let i = 0; i < 70; i++) enqueueDoc('widget-chat', `m${i}`, { i })

    await expect(flushOutbox()).resolves.toBe(false)

    expect(landed()).toHaveLength(70)
    expect(pendingWrites()).toBe(1)
    vi.mocked(console.error).mockRestore()
  })

  it('a network failure still re-queues everything, without splitting the batch', async () => {
    upsertImpl = async () => ({ error: { message: 'FetchError: Failed to fetch', code: '' }, status: 0 })
    for (const id of ['w1', 'w2', 'w3']) enqueueDoc('widget', id, { id })

    await expect(flushOutbox()).resolves.toBe(false)

    expect(calls).toHaveLength(1)
    expect(pendingWrites()).toBe(3)
    expect(outboxStatus().value).toBe('offline')
  })

  it('a database timeout splits the batch; a single slow row stays queued but lets the rest land', async () => {
    upsertImpl = refuse((r) => r.doc_id === 'slow', { message: 'canceling statement due to statement timeout', code: '57014' }, 500)
    for (const id of ['w1', 'slow', 'w2']) enqueueDoc('widget', id, { id })

    await expect(flushOutbox()).resolves.toBe(false)

    expect(new Set(landed())).toEqual(new Set(['w1', 'w2']))
    expect(pendingWrites()).toBe(1)
    expect(hasPendingWrite('widget', 'slow')).toBe(true)

    upsertImpl = async () => ({ error: null, status: 201 })
    await expect(flushOutbox()).resolves.toBe(true)
    expect(pendingWrites()).toBe(0)
  })

  it('a gateway 5xx right after another batch landed is about that batch: split, never block', async () => {
    upsertImpl = refuse((r) => r.doc_id === 'slow', { message: 'Gateway Timeout' }, 504)
    for (let i = 0; i < 50; i++) enqueueDoc('widget-chat', `m${i}`, { i }) // batch 1 lands
    for (const id of ['w1', 'slow', 'w2']) enqueueDoc('widget', id, { id }) // batch 2 hits the 504

    await expect(flushOutbox()).resolves.toBe(false)

    expect(landed()).toHaveLength(52)
    expect(pendingWrites()).toBe(1)
    expect(hasPendingWrite('widget', 'slow')).toBe(true)
  })

  it('a 5xx before anything landed is still an outage: everything re-queued, no splitting', async () => {
    upsertImpl = async () => ({ error: { message: 'Bad gateway' }, status: 502 })
    for (const id of ['w1', 'w2', 'w3']) enqueueDoc('widget', id, { id })

    await expect(flushOutbox()).resolves.toBe(false)

    expect(calls).toHaveLength(1)
    expect(pendingWrites()).toBe(3)
    expect(outboxStatus().value).toBe('offline')
  })

  it('repairs strings jsonb refuses before sending, instead of failing the batch', async () => {
    enqueueDoc('widget-data', 'w1:quote', { text: 'cut emoji \ud83d', nul: 'a\u0000b', ok: 'pair 😀' })

    await expect(flushOutbox()).resolves.toBe(true)

    expect(calls[0]!.rows[0]!.data).toEqual({ text: 'cut emoji \ufffd', nul: 'a\ufffdb', ok: 'pair 😀' })
    // the cache keeps what the widget wrote
    expect(cacheGet('widget-data', 'w1:quote')).toEqual({ text: 'cut emoji \ud83d', nul: 'a\u0000b', ok: 'pair 😀' })
  })
})

describe('classifyUpsertError', () => {
  it.each([
    [{ message: 'network down' }, 'retry'],
    [{ message: 'FetchError: Failed to fetch', code: '', status: 0 }, 'retry'],
    [{ message: 'JWT expired', code: 'PGRST301', status: 401 }, 'retry'],
    [{ message: 'new row violates row-level security policy', code: '42501', status: 403 }, 'retry'],
    [{ message: 'Too many requests', status: 429 }, 'retry'],
    [{ message: 'Bad gateway', status: 502 }, 'retry'],
    [{ message: 'unsupported Unicode escape sequence', code: '22P05', status: 400 }, 'reject'],
    [{ message: 'invalid input syntax for type json', code: '22P02', status: 400 }, 'reject'],
    [{ message: 'violates check constraint', code: '23514', status: 400 }, 'reject'],
    [{ message: 'total size of jsonb object elements exceeds the maximum', code: '54000', status: 500 }, 'reject'],
    [{ message: 'Request Entity Too Large', status: 413 }, 'reject'],
    [{ message: 'All object keys must match', code: 'PGRST102', status: 400 }, 'reject'],
    [{ message: 'TypeError: Converting circular structure to JSON', code: '', status: 0 }, 'reject'],
    [{ message: 'canceling statement due to statement timeout', code: '57014', status: 500 }, 'timeout']
  ])('%j → %s', (error, kind) => {
    expect(classifyUpsertError(error)).toBe(kind)
  })
})
