// The ctx.scores handler of the widget bridge (sandbox-v40, 0174). The pure
// parsing is covered in test/widgets/scores.test.ts; this file checks the WIRING:
//
//   * the game key is the host's — pinned key, else lineage, else (a record with
//     no lineage) the widget's own id — and never anything the widget sends;
//   * in a browser it is a plain RPC with the viewer's session; signed out, a
//     submit resolves `signed_out` without touching the network;
//   * inside the app's WebView it goes to the app's handler instead, and an app
//     that does not answer (older build) degrades to "unavailable";
//   * every expected state RESOLVES — a game must never crash on its board.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

// These handler fixtures do not open a private widget data session.
vi.mock('~/composables/widgets/useDesktopWidgetPersistence', () => ({
  useDesktopWidgetPersistence: () => ({ resolve: async () => null, dispose() {} }),
  canUseWidgetJournalOffline: () => false
}))

vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({ connections: { value: {} }, ensureLoaded: async () => {}, runtimeConnFor: () => null })
}))
vi.mock('~/composables/widgets/useWidgetConnections', () => ({
  useWidgetConnections: () => ({ record: vi.fn(), clear: vi.fn() })
}))
vi.mock('~/composables/widgets/useWidgetDataCalls', () => ({
  useWidgetDataCalls: () => ({ record: vi.fn(), list: () => [], clear: vi.fn() })
}))
vi.mock('~/connections/dataHub', () => ({ hubSubscribe: () => () => {}, hubHistory: vi.fn(async () => []) }))
vi.mock('~/composables/links/useWidgetBus', () => ({
  useWidgetBus: () => ({
    registerBridge: vi.fn(() => vi.fn()),
    unregisterBridge: vi.fn(),
    registerLink: vi.fn(),
    unregisterLink: vi.fn(),
    publish: vi.fn(),
    emitFromLink: vi.fn()
  })
}))

const { records } = vi.hoisted(() => ({ records: new Map<string, Record<string, unknown> | null>() }))
vi.mock('~/widgets/db', () => ({
  getWidgetState: vi.fn(async () => ({})),
  setWidgetState: vi.fn(async () => {}),
  getWidgetRecord: vi.fn(async (id: string) => records.get(id) ?? null)
}))

const { authState } = vi.hoisted(() => ({
  authState: {
    isAuthenticated: { value: false },
    userId: { value: null as string | null },
    profile: { value: null as Record<string, unknown> | null }
  }
}))
vi.mock('~/composables/account/useAuth', () => ({ useAuth: () => authState }))

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
mockNuxtImport('useSupabaseClient', () => () => ({ rpc, from: vi.fn() }))

import { useWidgetBridge } from '~/composables/widgets/useWidgetBridge'
import { widgetTheme } from '~/widgets/theme'

const LINEAGE = '6f1c2a40-0000-4000-8000-000000000001'
const BOARD = {
  period: 'all',
  total: 3,
  top: [
    { rank: 1, userId: 'u2', username: 'bob', name: 'Bob', avatarUrl: null, score: 90, at: '2026-10-25T10:00:00Z' },
    { rank: 2, userId: 'u1', username: 'me', name: 'Me', avatarUrl: 'https://x/a.png', score: 40, at: '2026-10-25T11:00:00Z' }
  ],
  me: { rank: 2, best: 40, at: '2026-10-25T11:00:00Z', total: 3 }
}

function makeBridge(opts: { widgetId?: string; lineageId?: string | null; scoresGameKey?: string | null } = {}) {
  const win = { postMessage: vi.fn() }
  const iframe = { contentWindow: win, getBoundingClientRect: () => ({ left: 0, top: 0 }) } as unknown as HTMLIFrameElement
  const bridge = useWidgetBridge({
    iframe: () => iframe,
    widgetId: () => opts.widgetId ?? 'w-111111',
    files: () => [{ path: 'index.js', code: 'export function render(){}' }],
    theme: () => widgetTheme(false),
    onContextMenu: vi.fn(),
    onFocus: vi.fn(),
    onShortcutKey: vi.fn(),
    onLog: vi.fn(),
    onEmbed: vi.fn(),
    ...(opts.lineageId !== undefined ? { lineageId: () => opts.lineageId ?? null } : {}),
    ...(opts.scoresGameKey !== undefined ? { scoresGameKey: () => opts.scoresGameKey ?? null } : {})
  })
  const send = (data: Record<string, unknown>) =>
    bridge.onMessage({ source: win, data: { __nexow: true, ...data } } as unknown as MessageEvent)
  const reply = async (reqId: number) => {
    await vi.waitFor(() => {
      expect(win.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'scores:response', reqId }), '*')
    })
    const call = win.postMessage.mock.calls.find(
      (c) => (c[0] as Record<string, unknown>).type === 'scores:response' && (c[0] as Record<string, unknown>).reqId === reqId
    )!
    return call[0] as { result?: Record<string, unknown>; error?: string }
  }
  return { send, reply }
}

beforeEach(() => {
  records.clear()
  records.set('w-111111', { id: 'w-111111', lineage: { id: LINEAGE, createdAt: 1 } })
  authState.isAuthenticated.value = true
  authState.userId.value = 'u1'
  rpc.mockReset()
  rpc.mockImplementation(async (name: string) => {
    if (name === 'submit_game_score') return { data: { ok: true, improved: true, best: 40, weekBest: 40, rank: 2, total: 3 }, error: null }
    if (name === 'game_scores_board') return { data: BOARD, error: null }
    return { data: null, error: { message: 'nope' } }
  })
})

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).flutter_inappwebview
})

describe('ctx.scores in a browser', () => {
  it('submits for the widget lineage with the viewer session', async () => {
    const h = makeBridge()
    h.send({ type: 'scores:request', reqId: 1, method: 'submit', params: { score: 39.6, game: 'forged-game-key' } })
    const r = await h.reply(1)
    expect(r.result).toEqual({ ok: true, improved: true, best: 40, weekBest: 40, rank: 2, total: 3 })
    // The widget's `game` is ignored: the host names the board.
    expect(rpc).toHaveBeenCalledWith('submit_game_score', { p_game: LINEAGE, p_score: 40 })
  })

  it('reads the board once and flags the viewer row', async () => {
    const h = makeBridge()
    h.send({ type: 'scores:request', reqId: 2, method: 'board', params: { period: 'week', limit: 500 } })
    const r = await h.reply(2)
    expect(rpc).toHaveBeenCalledWith('game_scores_board', { p_game: LINEAGE, p_period: 'week', p_limit: 50 })
    const board = r.result as { top: Array<{ me: boolean; handle: string }>; me: unknown; available: boolean }
    expect(board.available).toBe(true)
    expect(board.top.map((e) => e.me)).toEqual([false, true])
    expect(board.top[0]!.handle).toBe('bob')
    expect(board.me).toEqual({ rank: 2, best: 40, total: 3, at: Date.parse('2026-10-25T11:00:00Z') })
  })

  it('falls back to the widget id for a record that predates lineage', async () => {
    records.set('w-111111', { id: 'w-111111' })
    const h = makeBridge()
    h.send({ type: 'scores:request', reqId: 3, method: 'submit', params: { score: 5 } })
    await h.reply(3)
    expect(rpc).toHaveBeenCalledWith('submit_game_score', { p_game: 'w-111111', p_score: 5 })
  })

  it('prefers the host-pinned key, then an injected lineage', async () => {
    const pinned = makeBridge({ scoresGameKey: 'pinned-key-1', lineageId: LINEAGE })
    pinned.send({ type: 'scores:request', reqId: 4, method: 'submit', params: { score: 1 } })
    await pinned.reply(4)
    expect(rpc).toHaveBeenLastCalledWith('submit_game_score', { p_game: 'pinned-key-1', p_score: 1 })

    const preview = makeBridge({ widgetId: 'preview:post-1', lineageId: 'published-lineage' })
    preview.send({ type: 'scores:request', reqId: 5, method: 'submit', params: { score: 2 } })
    await preview.reply(5)
    expect(rpc).toHaveBeenLastCalledWith('submit_game_score', { p_game: 'published-lineage', p_score: 2 })
  })

  it('resolves expected states instead of rejecting', async () => {
    authState.isAuthenticated.value = false
    authState.userId.value = null
    const h = makeBridge()
    h.send({ type: 'scores:request', reqId: 6, method: 'submit', params: { score: 10 } })
    expect((await h.reply(6)).result).toEqual({ ok: false, reason: 'signed_out' })
    h.send({ type: 'scores:request', reqId: 7, method: 'submit', params: { score: 'lots' } })
    expect((await h.reply(7)).result).toEqual({ ok: false, reason: 'invalid' })
    expect(rpc).not.toHaveBeenCalledWith('submit_game_score', expect.anything())

    // A preview with no record and no lineage has no board at all.
    records.clear()
    const orphan = makeBridge({ widgetId: 'preview:x' })
    orphan.send({ type: 'scores:request', reqId: 8, method: 'board', params: {} })
    expect((await orphan.reply(8)).result).toMatchObject({ available: false, top: [], me: null })

    // A server without 0174 answers an error: the widget still gets a board.
    authState.isAuthenticated.value = true
    authState.userId.value = 'u1'
    rpc.mockResolvedValue({ data: null, error: { message: 'function does not exist' } })
    h.send({ type: 'scores:request', reqId: 9, method: 'board', params: {} })
    expect((await h.reply(9)).result).toMatchObject({ available: false })
    h.send({ type: 'scores:request', reqId: 10, method: 'submit', params: { score: 3 } })
    expect((await h.reply(10)).result).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('rejects an unknown method', async () => {
    const h = makeBridge()
    h.send({ type: 'scores:request', reqId: 11, method: 'wipe', params: {} })
    expect((await h.reply(11)).error).toMatch(/unknown method/)
  })
})

describe('ctx.scores inside the app', () => {
  it('relays to the app handler, never to the cookie client', async () => {
    authState.isAuthenticated.value = false
    const callHandler = vi.fn(async (_name: string, req: Record<string, unknown>) =>
      req.method === 'submit'
        ? { ok: true, queued: true }
        : { ...BOARD, stale: true, viewer: 'u1' })
    ;(window as unknown as Record<string, unknown>).flutter_inappwebview = { callHandler }
    const h = makeBridge({ scoresGameKey: LINEAGE })
    h.send({ type: 'scores:request', reqId: 1, method: 'submit', params: { score: 12 } })
    expect((await h.reply(1)).result).toEqual({ ok: true, queued: true })
    expect(callHandler).toHaveBeenCalledWith('nexowScores', { method: 'submit', game: LINEAGE, score: 12 })

    h.send({ type: 'scores:request', reqId: 2, method: 'board', params: { period: 'all' } })
    const board = (await h.reply(2)).result as { stale?: boolean; top: Array<{ me: boolean }> }
    expect(board.stale).toBe(true)
    expect(board.top.map((e) => e.me)).toEqual([false, true])
    expect(callHandler).toHaveBeenCalledWith('nexowScores', { method: 'board', game: LINEAGE, period: 'all', limit: 10 })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('degrades to unavailable when the app predates the handler', async () => {
    ;(window as unknown as Record<string, unknown>).flutter_inappwebview = { callHandler: vi.fn(async () => null) }
    const h = makeBridge({ scoresGameKey: LINEAGE })
    h.send({ type: 'scores:request', reqId: 1, method: 'submit', params: { score: 12 } })
    expect((await h.reply(1)).result).toEqual({ ok: false, reason: 'unavailable' })
    h.send({ type: 'scores:request', reqId: 2, method: 'board', params: {} })
    expect((await h.reply(2)).result).toMatchObject({ available: false })
  })
})
