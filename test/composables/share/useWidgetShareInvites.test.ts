// The one store behind every surface that shows a privately sent widget as an
// invitation (inbox row, message card, arrival toast). What it has to hold:
//
//   * ONE state per share, so an answer given anywhere is the answer everywhere;
//   * nothing invented server-side: adding is accept_widget_share, declining is
//     the recipient's DELETE on their own pending row, and the inbox is the
//     shares themselves — never the code, which a card does not need;
//   * a refusal is only claimed when a row was really deleted;
//   * arrival is heard through the DM that carries the link — as a ping to
//     re-read the inbox, never as row data — and only a NEW pending invitation
//     is announced.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { resetWidgetShareInvites, useWidgetShareInvites } from '~/composables/share/useWidgetShareInvites'

const A = '11111111-2222-4333-8444-555555555555'
const B = '22222222-3333-4444-8555-666666666666'

interface Op { method: string, args: unknown[] }

const state = vi.hoisted(() => ({
  viewer: 'me' as string | null,
  rows: [] as Record<string, unknown>[],
  icons: {} as Record<string, unknown>,
  iconError: false,
  readError: false,
  deleteError: null as unknown,
  calls: [] as { table: string, ops: { method: string, args: unknown[] }[] }[],
  rpc: vi.fn(),
  cloud: true,
  handlers: [] as ((payload: { new: Record<string, unknown> }) => void)[],
  removeChannel: vi.fn()
}))

function has(ops: Op[], method: string) {
  return ops.some((o) => o.method === method)
}
function arg(ops: Op[], method: string, column: string) {
  return ops.find((o) => o.method === method && o.args[0] === column)?.args[1]
}

function answer(table: string, ops: Op[]) {
  if (table === 'profiles') {
    const ids = arg(ops, 'in', 'id') as string[]
    return { data: ids.map((id) => ({ id, username: id, display_name: id.toUpperCase(), avatar_url: null })), error: null }
  }
  if (has(ops, 'delete')) {
    if (state.deleteError) return { data: null, error: state.deleteError }
    const id = arg(ops, 'eq', 'id')
    const hit = state.rows.filter((r) => r.id === id && r.recipient_id === arg(ops, 'eq', 'recipient_id') && !r.accepted_at)
    state.rows = state.rows.filter((r) => !hit.includes(r))
    return { data: hit.map((r) => ({ id: r.id })), error: null }
  }
  const columns = String(ops.find((o) => o.method === 'select')?.args[0] ?? '')
  if (columns === 'id, icon') {
    if (state.iconError) return { data: null, error: { code: '42703', message: 'column does not exist' } }
    return { data: (arg(ops, 'in', 'id') as string[]).map((id) => ({ id, icon: state.icons[id] ?? null })), error: null }
  }
  if (state.readError) return { data: null, error: { message: 'boom' } }
  if (has(ops, 'maybeSingle')) {
    return { data: state.rows.find((r) => r.id === arg(ops, 'eq', 'id')) ?? null, error: null }
  }
  return {
    data: state.rows.filter((r) => r.recipient_id === arg(ops, 'eq', 'recipient_id') && !r.accepted_at),
    error: null
  }
}

function client() {
  return {
    from(table: string) {
      const ops: Op[] = []
      state.calls.push({ table, ops })
      const chain: Record<string, unknown> = {}
      for (const method of ['select', 'eq', 'is', 'in', 'order', 'limit', 'delete', 'maybeSingle']) {
        chain[method] = (...args: unknown[]) => { ops.push({ method, args }); return chain }
      }
      chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve().then(() => answer(table, ops)).then(resolve, reject)
      return chain
    },
    rpc: state.rpc,
    channel: () => {
      const ch = {
        on: (_e: string, _f: unknown, handler: (payload: { new: Record<string, unknown> }) => void) => {
          state.handlers.push(handler)
          return ch
        },
        subscribe: () => ch
      }
      return ch
    },
    removeChannel: state.removeChannel
  }
}

mockNuxtImport('useSupabaseClient', () => () => client())
mockNuxtImport('useAuth', () => () => ({ userId: ref(state.viewer), isAuthenticated: ref(!!state.viewer) }))
vi.mock('~/sync/mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/sync/mode')>()),
  isCloudMode: () => state.cloud
}))

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  sender_id: 'alice',
  recipient_id: 'me',
  title: 'Revenue monitor',
  created_at: '2026-11-19T10:00:00Z',
  accepted_at: null,
  accepted_widget_id: null,
  ...over
})

describe('useWidgetShareInvites', () => {
  beforeEach(() => {
    resetWidgetShareInvites()
    localStorage.clear()
    state.viewer = 'me'
    state.rows = [row(A)]
    state.icons = {}
    state.iconError = false
    state.readError = false
    state.deleteError = null
    state.calls = []
    state.cloud = true
    state.handlers = []
    state.rpc.mockReset()
    state.removeChannel.mockReset()
  })

  it('lists the viewer\'s pending invitations with sender and icon, never the code', async () => {
    state.icons[A] = { kind: 'image', url: 'https://cdn/icon.jpg' }
    const store = useWidgetShareInvites()
    await store.loadIncoming()
    expect(store.incomingIds.value).toEqual([A])
    expect(store.entries.value[A]?.invite).toMatchObject({
      title: 'Revenue monitor',
      iconUrl: 'https://cdn/icon.jpg',
      sender: { display_name: 'ALICE' }
    })
    expect(store.statusOf(A)).toBe('pending')
    expect(store.unseenCount.value).toBe(1)
    const selects = state.calls
      .filter((c) => c.table === 'widget_direct_shares')
      .flatMap((c) => c.ops.filter((o) => o.method === 'select').map((o) => String(o.args[0])))
    expect(selects.length).toBeGreaterThan(0)
    for (const columns of selects) expect(columns).not.toMatch(/\b(code|files|prompt)\b/)
  })

  it('still shows an invitation on a backend without the icon column (0159)', async () => {
    state.iconError = true
    const store = useWidgetShareInvites()
    await store.loadIncoming()
    expect(store.entries.value[A]?.invite).toMatchObject({ title: 'Revenue monitor', iconUrl: null })
  })

  it('reads one share once however many cards ask, and calls a missing row unavailable', async () => {
    const store = useWidgetShareInvites()
    await Promise.all([store.ensure(A), store.ensure(A), store.ensure(A)])
    const reads = state.calls.filter((c) => c.table === 'widget_direct_shares' && c.ops.some((o) => o.method === 'maybeSingle'))
    expect(reads).toHaveLength(1)
    await store.ensure(A)
    expect(state.calls.filter((c) => c.ops.some((o) => o.method === 'maybeSingle'))).toHaveLength(1)

    await store.ensure(B)
    expect(store.statusOf(B)).toBe('unavailable')
  })

  it('keeps the last known state when a re-read fails', async () => {
    const store = useWidgetShareInvites()
    await store.ensure(A)
    state.readError = true
    await store.ensure(A, { force: true })
    expect(store.entries.value[A]?.load).toBe('error')
    expect(store.statusOf(A)).toBe('pending')
  })

  it('adds through accept_widget_share and marks the one shared entry added', async () => {
    state.rpc.mockResolvedValue({ data: 'widget-9', error: null })
    const store = useWidgetShareInvites()
    await store.loadIncoming()
    // A second surface reading the same store — the message card.
    const elsewhere = useWidgetShareInvites()
    expect(await store.accept(A)).toEqual({ ok: true, widgetId: 'widget-9' })
    expect(state.rpc).toHaveBeenCalledWith('accept_widget_share', { p_share_id: A })
    expect(elsewhere.statusOf(A)).toBe('added')
    expect(elsewhere.entries.value[A]?.invite?.acceptedWidgetId).toBe('widget-9')
    expect(elsewhere.unseenCount.value).toBe(0)
    expect(elsewhere.entries.value[A]?.busy).toBeNull()
  })

  it('turns a share taken back mid-press into unavailable, not an error state', async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: 'P0002', message: 'taken back' } })
    const store = useWidgetShareInvites()
    await store.loadIncoming()
    expect(await store.accept(A)).toEqual({ ok: false, problem: 'notFound' })
    expect(store.statusOf(A)).toBe('unavailable')
  })

  it('declines by deleting the viewer\'s own pending row, and remembers it on this device', async () => {
    const store = useWidgetShareInvites()
    await store.loadIncoming()
    expect(await store.decline(A)).toEqual({ ok: true })
    expect(state.rows).toHaveLength(0)
    const del = state.calls.find((c) => c.ops.some((o) => o.method === 'delete'))!
    expect(del.table).toBe('widget_direct_shares')
    expect(arg(del.ops, 'eq', 'recipient_id')).toBe('me')
    expect(del.ops.some((o) => o.method === 'is' && o.args[0] === 'accepted_at' && o.args[1] === null)).toBe(true)
    expect(store.statusOf(A)).toBe('declined')
    // The card keeps its title and sender after the row is gone.
    expect(store.entries.value[A]?.invite?.title).toBe('Revenue monitor')
    expect(store.unseenCount.value).toBe(0)

    // A reload of the app on this device: the row is gone, the refusal is not.
    resetWidgetShareInvites()
    const again = useWidgetShareInvites()
    await again.ensure(A)
    expect(again.statusOf(A)).toBe('declined')
    // …and it stays this account's memory only.
    resetWidgetShareInvites()
    state.viewer = 'someone-else'
    const other = useWidgetShareInvites()
    await other.ensure(A)
    expect(other.statusOf(A)).toBe('unavailable')
  })

  it('does not claim a refusal when nothing was deleted (added from another device)', async () => {
    const store = useWidgetShareInvites()
    await store.loadIncoming()
    state.rows = [row(A, { accepted_at: '2026-11-19T11:00:00Z', accepted_widget_id: 'w9' })]
    expect(await store.decline(A)).toEqual({ ok: false, problem: 'notFound' })
    expect(store.statusOf(A)).toBe('added')
    expect(store.declinedIds.value).toEqual([])
  })

  it('never lets the sender, or an added share, be "declined"', async () => {
    state.rows = [row(A, { sender_id: 'me', recipient_id: 'bob' })]
    const store = useWidgetShareInvites()
    await store.ensure(A)
    expect((await store.decline(A)).ok).toBe(false)
    expect(state.calls.some((c) => c.ops.some((o) => o.method === 'delete'))).toBe(false)
    expect(state.rows).toHaveLength(1)
  })

  it('reports a failed delete and leaves the invitation pending', async () => {
    state.deleteError = { message: 'denied' }
    const store = useWidgetShareInvites()
    await store.loadIncoming()
    expect(await store.decline(A)).toEqual({ ok: false, problem: 'other' })
    expect(store.statusOf(A)).toBe('pending')
  })

  it('keeps an answered invitation listed across a reload of the inbox, and drops one taken back', async () => {
    state.rows = [row(A), row(B, { title: 'Clock' })]
    state.rpc.mockResolvedValue({ data: 'widget-9', error: null })
    const store = useWidgetShareInvites()
    await store.loadIncoming()
    await store.accept(A)
    // Server truth after the accept; B was taken back by its sender.
    state.rows = [row(A, { accepted_at: '2026-11-19T11:00:00Z', accepted_widget_id: 'widget-9' })]
    await store.loadIncoming()
    expect(store.incomingIds.value).toEqual([A])
    expect(store.statusOf(A)).toBe('added')
    expect(store.statusOf(B)).toBe('unavailable')
    store.dismiss(A)
    expect(store.incomingIds.value).toEqual([])
  })

  it('counts an invitation in the badge until it has been looked at', async () => {
    const store = useWidgetShareInvites()
    await store.loadIncoming()
    expect(store.unseenCount.value).toBe(1)
    store.markAllSeen()
    expect(store.unseenCount.value).toBe(0)
    resetWidgetShareInvites()
    const again = useWidgetShareInvites()
    await again.loadIncoming()
    expect(again.unseenCount.value).toBe(0)
  })

  it('announces a share that lands by DM, and lists it first — without reading the event\'s row', async () => {
    state.rows = []
    const store = useWidgetShareInvites()
    await store.loadIncoming()
    store.startRealtime()
    expect(state.handlers).toHaveLength(1)
    state.rows = [row(B, { title: 'Clock' })]
    // The payload is a ping: nothing in it is used (realtime rows are advisory).
    state.handlers[0]!({ new: {} })
    await vi.waitFor(() => expect(store.arrival.value?.shareId).toBe(B))
    expect(store.incomingIds.value).toEqual([B])
    expect(store.entries.value[B]?.invite?.sender?.display_name).toBe('ALICE')
    store.stopRealtime()
    expect(state.removeChannel).toHaveBeenCalledTimes(1)
  })

  it('announces nothing for an ordinary message, or for what was already pending at boot', async () => {
    const store = useWidgetShareInvites()
    // First read of the session happens to be triggered by a DM: A was already
    // waiting, so it is listed but not news.
    await store.noteArrival()
    expect(store.incomingIds.value).toEqual([A])
    expect(store.arrival.value).toBeNull()
    // An ordinary message later: the inbox is unchanged.
    await store.noteArrival()
    expect(store.arrival.value).toBeNull()
  })

  it('collapses a burst of messages into one more read', async () => {
    const store = useWidgetShareInvites()
    await store.loadIncoming()
    state.calls = []
    await Promise.all([store.noteArrival(), store.noteArrival(), store.noteArrival(), store.noteArrival()])
    const reads = state.calls.filter((c) => c.table === 'widget_direct_shares' && c.ops.some((o) => o.method === 'order'))
    expect(reads).toHaveLength(2)
  })
})
