// The APP handlers of the widget bridge (sandbox-v37): backend:call, app:request,
// db:query, realtime:subscribe/unsubscribe. The pure decisions are covered in
// test/widgets/apps/bridgeReplies.test.ts; this file checks the WIRING —
//
//   * every reply goes back as `{ type: '<x>:response', reqId, ok, result | error }`,
//     the envelope the sandbox rejects on ok:false only;
//   * the viewer's session is the gate: signed out resolves the empty value and
//     never touches the network; signed in reaches /api/widgets/apps/* with the
//     resolved lineage + target;
//   * target resolution happens ONCE per document, however many calls land;
//   * join() asks the host consent modal first, and a decline is `false`;
//   * db:query runs through the viewer's Supabase client as an RLS-gated select
//     and a non-equality `where` never reaches it;
//   * channels are acquired per declared name, released on pause/unsubscribe,
//     re-acquired on resume, and events reach the frame as 'realtime:event'.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({
    connections: { value: {} },
    ensureLoaded: async () => {},
    runtimeConnFor: () => ({ providerId: 'binance', apiKey: 'k' })
  })
}))
vi.mock('~/composables/widgets/useWidgetConnections', () => ({
  useWidgetConnections: () => ({ record: vi.fn(), clear: vi.fn() })
}))
vi.mock('~/composables/widgets/useWidgetDataCalls', () => ({
  useWidgetDataCalls: () => ({ record: vi.fn(), list: () => [], clear: vi.fn() })
}))
vi.mock('~/connections/dataHub', () => ({
  hubSubscribe: () => () => {},
  hubHistory: vi.fn(async () => [])
}))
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

// The widget record the bridge resolves its lineage + app target from.
const { records } = vi.hoisted(() => ({ records: new Map<string, Record<string, unknown> | null>() }))
vi.mock('~/widgets/db', () => ({
  getWidgetState: vi.fn(async () => ({})),
  setWidgetState: vi.fn(async () => {}),
  getWidgetRecord: vi.fn(async (id: string) => records.get(id) ?? null)
}))

// The viewer's session — flipped per test.
const { authState } = vi.hoisted(() => ({
  authState: {
    isAuthenticated: { value: false },
    userId: { value: null as string | null },
    profile: { value: null as Record<string, unknown> | null }
  }
}))
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => authState
}))

// The channel registry — the bridge acquires through it; we record the calls.
const { acquireSpy, releaseSpy, consumers } = vi.hoisted(() => {
  const releaseSpy = vi.fn()
  const consumers = new Map<string, { onEvent: (e: string, p: unknown, f: string | null, at: number) => void }>()
  return {
    releaseSpy,
    consumers,
    acquireSpy: vi.fn((deploymentId: string, channel: string, consumer: { onEvent: (e: string, p: unknown, f: string | null, at: number) => void }) => {
      consumers.set(`${deploymentId}:${channel}`, consumer)
      return { release: releaseSpy }
    })
  }
})
vi.mock('~/composables/widgets/useWidgetAppChannels', () => ({
  useWidgetAppChannels: () => ({ acquire: acquireSpy })
}))

// The host consent modal — answered per test.
const { confirmSpy } = vi.hoisted(() => ({ confirmSpy: vi.fn(async () => true) }))
vi.mock('~/composables/widgets/useOrderConfirm', () => ({
  useOrderConfirm: () => ({ requestOrderConfirm: confirmSpy })
}))

// The viewer's Supabase client — only ctx.db.query reaches it, as a select chain.
const { rowsQuery } = vi.hoisted(() => ({
  rowsQuery: {
    calls: [] as Array<[string, unknown[]]>,
    rows: [] as unknown[],
    error: null as { message: string } | null
  }
}))
const supabase = {
  from: vi.fn((table: string) => {
    rowsQuery.calls.push(['from', [table]])
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'contains', 'order']) {
      chain[m] = (...args: unknown[]) => {
        rowsQuery.calls.push([m, args])
        return chain
      }
    }
    chain.range = (...args: unknown[]) => {
      rowsQuery.calls.push(['range', args])
      return Promise.resolve({ data: rowsQuery.rows, error: rowsQuery.error })
    }
    return chain
  }),
  rpc: vi.fn(async () => ({ data: null, error: null }))
}
mockNuxtImport('useSupabaseClient', () => () => supabase)

import { useWidgetBridge } from '~/composables/widgets/useWidgetBridge'
import { widgetTheme } from '~/widgets/theme'

const MANIFEST = JSON.stringify({
  version: 1,
  slug: 'btc-desk',
  name: 'BTC Desk',
  channels: { ticks: { subscribe: 'public', publish: 'backend' } }
})

function makeBridge(opts: { app?: boolean; lineageId?: string | null } = {}) {
  const win = { postMessage: vi.fn() }
  const iframe = { contentWindow: win, getBoundingClientRect: () => ({ left: 0, top: 0 }) } as unknown as HTMLIFrameElement
  const files = [{ path: 'index.js', code: 'export function render(){}' }]
  if (opts.app !== false) files.push({ path: 'app.json', code: MANIFEST })
  const bridge = useWidgetBridge({
    iframe: () => iframe,
    widgetId: () => 'w1',
    files: () => files,
    theme: () => widgetTheme(false),
    onContextMenu: vi.fn(),
    onFocus: vi.fn(),
    onShortcutKey: vi.fn(),
    onLog: vi.fn(),
    onEmbed: vi.fn(),
    title: () => 'BTC Desk',
    ...(opts.lineageId !== undefined ? { lineageId: () => opts.lineageId ?? null } : {})
  })
  const send = (data: Record<string, unknown>) =>
    bridge.onMessage({ source: win, data: { __nexow: true, ...data } } as unknown as MessageEvent)
  /** The reply posted for a reqId, once it lands. */
  const reply = async (type: string, reqId: number) => {
    await vi.waitFor(() => {
      expect(win.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type, reqId }), '*')
    })
    const call = win.postMessage.mock.calls.find(
      (c) => (c[0] as Record<string, unknown>).type === type && (c[0] as Record<string, unknown>).reqId === reqId
    )!
    return call[0] as Record<string, unknown>
  }
  return { bridge, win, send, reply }
}

type FetchMock = ReturnType<typeof vi.fn>
let fetchMock: FetchMock

// Both readers: the bridge's shared postJson() (target resolution) reads
// `.json()`, the app routes' appPost() reads `.text()` so it can keep an
// `{ ok:false }` body that arrived with a 4xx.
function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body }
}

beforeEach(() => {
  records.clear()
  records.set('w1', { id: 'w1', lineage: { id: 'lin-1', createdAt: 1, originAuthorUsername: 'alice' } })
  authState.isAuthenticated.value = true
  authState.userId.value = 'u1'
  authState.profile.value = { username: 'me', display_name: 'Me', avatar_url: null }
  acquireSpy.mockClear()
  releaseSpy.mockClear()
  consumers.clear()
  confirmSpy.mockReset()
  confirmSpy.mockResolvedValue(true)
  rowsQuery.calls.length = 0
  rowsQuery.rows = []
  rowsQuery.error = null
  supabase.from.mockClear()
  fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/widgets/apps/resolve') return jsonResponse({ deploymentId: 'dep-canon', live: true })
    if (url === '/api/widgets/apps/call') return jsonResponse({ ok: true, result: { px: 42 } })
    if (url === '/api/widgets/apps/me') return jsonResponse(null)
    if (url === '/api/widgets/apps/join') return jsonResponse({ ok: true, role: 'member', status: 'active' })
    if (url === '/api/widgets/apps/members') return jsonResponse([{ id: 'u2', username: 'bob', role: 'owner' }])
    return jsonResponse({ statusMessage: 'nope' }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
})

const bodyOf = (call: unknown[]) => JSON.parse((call[1] as { body: string }).body) as Record<string, unknown>
const postsTo = (url: string) => fetchMock.mock.calls.filter((c) => c[0] === url)

describe('backend:call', () => {
  it('resolves the canonical target once, calls the route with the session, and replies ok:true', async () => {
    const h = makeBridge()
    h.send({ type: 'backend:call', reqId: 1, name: 'quote', input: { symbol: 'BTC' } })
    h.send({ type: 'backend:call', reqId: 2, name: 'quote', input: { symbol: 'ETH' } })

    expect(await h.reply('backend:response', 1)).toEqual({ __nexow: true, type: 'backend:response', reqId: 1, ok: true, result: { px: 42 } })
    await h.reply('backend:response', 2)

    expect(postsTo('/api/widgets/apps/resolve')).toHaveLength(1)
    expect(bodyOf(postsTo('/api/widgets/apps/resolve')[0]!)).toEqual({ lineageId: 'lin-1' })
    const calls = postsTo('/api/widgets/apps/call')
    expect(calls).toHaveLength(2)
    expect(bodyOf(calls[0]!)).toEqual({ lineageId: 'lin-1', target: 'canonical', name: 'quote', input: { symbol: 'BTC' } })
  })

  it("an 'own' record targets its own deployment without asking the server", async () => {
    records.set('w1', {
      id: 'w1',
      lineage: { id: 'lin-1', createdAt: 1 },
      app: { target: 'own', deploymentId: 'dep-mine', status: { state: 'live', at: 1 } }
    })
    const h = makeBridge()
    h.send({ type: 'backend:call', reqId: 1, name: 'quote' })
    await h.reply('backend:response', 1)

    expect(postsTo('/api/widgets/apps/resolve')).toHaveLength(0)
    expect(bodyOf(postsTo('/api/widgets/apps/call')[0]!)).toMatchObject({ target: 'own', input: null })
  })

  it('a signed-out viewer gets null and the network is never touched', async () => {
    authState.isAuthenticated.value = false
    const h = makeBridge()
    h.send({ type: 'backend:call', reqId: 1, name: 'quote' })

    expect(await h.reply('backend:response', 1)).toMatchObject({ ok: true, result: null })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('nothing deployed resolves null; a `reason` case resolves null too', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/resolve') return jsonResponse({ deploymentId: null, live: false })
      return jsonResponse({ ok: true, result: null, reason: 'forbidden' })
    })
    const h = makeBridge()
    h.send({ type: 'backend:call', reqId: 1, name: 'quote' })
    expect(await h.reply('backend:response', 1)).toMatchObject({ ok: true, result: null })
    expect(postsTo('/api/widgets/apps/call')).toHaveLength(0)

    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/resolve') return jsonResponse({ deploymentId: 'dep-canon', live: true })
      return jsonResponse({ ok: true, result: null, reason: 'forbidden' })
    })
    const h2 = makeBridge()
    h2.send({ type: 'backend:call', reqId: 7, name: 'quote' })
    expect(await h2.reply('backend:response', 7)).toMatchObject({ ok: true, result: null })
  })

  it("a backend error rejects with the route's message; an HTTP failure as 'backend unreachable'", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/resolve') return jsonResponse({ deploymentId: 'dep-canon', live: true })
      return jsonResponse({ ok: false, error: 'quote: symbol required' }, 400)
    })
    const h = makeBridge()
    h.send({ type: 'backend:call', reqId: 1, name: 'quote' })
    expect(await h.reply('backend:response', 1)).toMatchObject({ ok: false, error: 'quote: symbol required' })

    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/resolve') return jsonResponse({ deploymentId: 'dep-canon', live: true })
      return { ok: false, status: 502, text: async () => '<html>bad gateway</html>' }
    })
    const h2 = makeBridge()
    h2.send({ type: 'backend:call', reqId: 2, name: 'quote' })
    expect(await h2.reply('backend:response', 2)).toMatchObject({ ok: false, error: 'backend unreachable' })
  })

  it('a missing route name is a program error, not a network call', async () => {
    const h = makeBridge()
    h.send({ type: 'backend:call', reqId: 1, name: '' })
    expect(await h.reply('backend:response', 1)).toMatchObject({ ok: false, error: expect.stringContaining('route name') })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('app:request', () => {
  it('target() answers locally from the resolved deployment', async () => {
    const h = makeBridge()
    h.send({ type: 'app:request', reqId: 1, method: 'target' })
    expect(await h.reply('app:response', 1)).toMatchObject({
      ok: true, result: { target: 'canonical', deploymentId: 'dep-canon', live: true }
    })
    expect(postsTo('/api/widgets/apps/call')).toHaveLength(0)
  })

  it('me() normalises the row and null stays null', async () => {
    const h = makeBridge()
    h.send({ type: 'app:request', reqId: 1, method: 'me' })
    expect(await h.reply('app:response', 1)).toMatchObject({ ok: true, result: null })

    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/resolve') return jsonResponse({ deploymentId: 'dep-canon', live: true })
      return jsonResponse({ id: 'u1', username: 'me', role: 'admin', status: 'active' })
    })
    const h2 = makeBridge()
    h2.send({ type: 'app:request', reqId: 2, method: 'me' })
    expect(await h2.reply('app:response', 2)).toMatchObject({
      ok: true, result: { id: 'u1', username: 'me', name: null, avatarUrl: null, role: 'admin', status: 'active' }
    })
  })

  it('members() clamps the limit and drops rows without an id', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/resolve') return jsonResponse({ deploymentId: 'dep-canon', live: true })
      return jsonResponse([{ id: 'u2', username: 'bob', role: 'owner' }, { username: 'ghost' }])
    })
    const h = makeBridge()
    h.send({ type: 'app:request', reqId: 1, method: 'members', params: { limit: 5000 } })
    const r = await h.reply('app:response', 1)
    expect(r.result).toEqual([{ id: 'u2', username: 'bob', name: null, avatarUrl: null, role: 'owner', status: 'active' }])
    expect(bodyOf(postsTo('/api/widgets/apps/members')[0]!)).toEqual({ lineageId: 'lin-1', target: 'canonical', limit: 200 })
  })

  it('join() asks the host consent modal first and a decline is false (no join request)', async () => {
    confirmSpy.mockResolvedValue(false)
    const h = makeBridge()
    h.send({ type: 'app:request', reqId: 1, method: 'join' })
    expect(await h.reply('app:response', 1)).toMatchObject({ ok: true, result: false })

    expect(confirmSpy).toHaveBeenCalledWith({
      kind: 'appJoin', widgetTitle: 'BTC Desk', appName: 'BTC Desk', ownerName: 'alice'
    })
    expect(postsTo('/api/widgets/apps/join')).toHaveLength(0)
  })

  it('join() after consent posts the join and reflects the server answer', async () => {
    const h = makeBridge()
    h.send({ type: 'app:request', reqId: 1, method: 'join' })
    expect(await h.reply('app:response', 1)).toMatchObject({ ok: true, result: true })
    expect(bodyOf(postsTo('/api/widgets/apps/join')[0]!)).toEqual({ lineageId: 'lin-1', target: 'canonical' })
  })

  it('join() skips the modal for someone who is already an active member', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/resolve') return jsonResponse({ deploymentId: 'dep-canon', live: true })
      if (url === '/api/widgets/apps/me') return jsonResponse({ id: 'u1', role: 'member', status: 'active' })
      return jsonResponse({ ok: true })
    })
    const h = makeBridge()
    h.send({ type: 'app:request', reqId: 1, method: 'join' })
    expect(await h.reply('app:response', 1)).toMatchObject({ ok: true, result: true })
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('signed out: me/join/members resolve their empty values without a request', async () => {
    authState.isAuthenticated.value = false
    const h = makeBridge()
    h.send({ type: 'app:request', reqId: 1, method: 'me' })
    h.send({ type: 'app:request', reqId: 2, method: 'join' })
    h.send({ type: 'app:request', reqId: 3, method: 'members' })
    expect(await h.reply('app:response', 1)).toMatchObject({ ok: true, result: null })
    expect(await h.reply('app:response', 2)).toMatchObject({ ok: true, result: false })
    expect(await h.reply('app:response', 3)).toMatchObject({ ok: true, result: [] })
    expect(postsTo('/api/widgets/apps/me')).toHaveLength(0)
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('an unknown method is a program error', async () => {
    const h = makeBridge()
    h.send({ type: 'app:request', reqId: 1, method: 'leave' })
    expect(await h.reply('app:response', 1)).toMatchObject({ ok: false, error: expect.stringContaining('unknown method') })
  })
})

describe('db:query', () => {
  it('runs an RLS-gated select on widget_app_rows for the resolved deployment and pages the rows', async () => {
    rowsQuery.rows = [
      { id: 'r1', data: { status: 'open' }, created_by: 'u2', created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z' }
    ]
    const h = makeBridge()
    h.send({ type: 'db:query', reqId: 1, collection: 'orders', q: { where: { status: 'open' }, sort: '-createdAt', limit: 1, cursor: '10' } })
    const r = await h.reply('db:response', 1)

    expect(r).toMatchObject({
      ok: true,
      result: { rows: [expect.objectContaining({ id: 'r1', createdBy: 'u2', data: { status: 'open' } })], cursor: '11' }
    })
    expect(rowsQuery.calls).toEqual([
      ['from', ['widget_app_rows']],
      ['select', ['id, data, created_by, created_at, updated_at']],
      ['eq', ['deployment_id', 'dep-canon']],
      ['eq', ['collection', 'orders']],
      ['eq', ['deleted', false]],
      ['contains', ['data', { status: 'open' }]],
      ['order', ['created_at', { ascending: false }]],
      ['range', [10, 10]]
    ])
  })

  it('a non-equality where is refused BEFORE any select, with the message that names the fix', async () => {
    const h = makeBridge()
    h.send({ type: 'db:query', reqId: 1, collection: 'orders', q: { where: { score: { gt: 1 } } } })
    expect(await h.reply('db:response', 1)).toMatchObject({
      ok: false, error: 'unsupported where op on the client — query it from the backend'
    })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('signed out, or nothing deployed, is an empty page — not an error, not a select', async () => {
    authState.isAuthenticated.value = false
    const h = makeBridge()
    h.send({ type: 'db:query', reqId: 1, collection: 'orders' })
    expect(await h.reply('db:response', 1)).toMatchObject({ ok: true, result: { rows: [], cursor: null } })

    authState.isAuthenticated.value = true
    fetchMock.mockImplementation(async () => jsonResponse({ deploymentId: null, live: false }))
    const h2 = makeBridge()
    h2.send({ type: 'db:query', reqId: 2, collection: 'orders' })
    expect(await h2.reply('db:response', 2)).toMatchObject({ ok: true, result: { rows: [], cursor: null } })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('a PostgREST error reaches the widget as a rejection', async () => {
    rowsQuery.error = { message: 'permission denied for table widget_app_rows' }
    const h = makeBridge()
    h.send({ type: 'db:query', reqId: 1, collection: 'orders' })
    expect(await h.reply('db:response', 1)).toMatchObject({ ok: false, error: 'permission denied for table widget_app_rows' })
  })
})

describe('realtime:subscribe / unsubscribe', () => {
  it('acquires the (deployment, channel) once, delivers events into the frame, releases on unsubscribe', async () => {
    const h = makeBridge()
    h.send({ type: 'realtime:subscribe', channel: 'ticks' })
    await vi.waitFor(() => expect(acquireSpy).toHaveBeenCalledWith('dep-canon', 'ticks', expect.anything()))
    expect(acquireSpy).toHaveBeenCalledTimes(1)

    consumers.get('dep-canon:ticks')!.onEvent('fill', { px: 1 }, 'u9', 123)
    expect(h.win.postMessage).toHaveBeenCalledWith(
      { type: 'realtime:event', channel: 'ticks', event: 'fill', payload: { px: 1 }, from: 'u9', at: 123, __nexow: true },
      '*'
    )

    h.send({ type: 'realtime:unsubscribe', channel: 'ticks' })
    expect(releaseSpy).toHaveBeenCalledTimes(1)
  })

  it('drops an undeclared channel and a malformed name without opening a socket', async () => {
    const h = makeBridge()
    h.send({ type: 'realtime:subscribe', channel: 'not-in-manifest' })
    h.send({ type: 'realtime:subscribe', channel: 'widget-app:x:y' })
    h.send({ type: 'realtime:subscribe', channel: 42 })
    // Let any target resolution settle before asserting nothing happened.
    h.send({ type: 'app:request', reqId: 9, method: 'target' })
    await h.reply('app:response', 9)
    expect(acquireSpy).not.toHaveBeenCalled()
  })

  it('a tree without a manifest lets the name through (RLS is the real gate)', async () => {
    const h = makeBridge({ app: false })
    h.send({ type: 'realtime:subscribe', channel: 'anything' })
    await vi.waitFor(() => expect(acquireSpy).toHaveBeenCalledWith('dep-canon', 'anything', expect.anything()))
  })

  it('pause releases every channel, resume re-acquires the wanted ones, dispose lets go for good', async () => {
    const h = makeBridge()
    h.send({ type: 'realtime:subscribe', channel: 'ticks' })
    await vi.waitFor(() => expect(acquireSpy).toHaveBeenCalledTimes(1))

    h.bridge.pauseData()
    expect(releaseSpy).toHaveBeenCalledTimes(1)

    h.bridge.resumeData()
    await vi.waitFor(() => expect(acquireSpy).toHaveBeenCalledTimes(2))

    h.bridge.dispose()
    expect(releaseSpy).toHaveBeenCalledTimes(2)
    // A subscribe landing after dispose (a late message) must not acquire.
    h.send({ type: 'realtime:subscribe', channel: 'ticks' })
    h.bridge.resumeData()
    await new Promise((r) => setTimeout(r, 10))
    expect(acquireSpy).toHaveBeenCalledTimes(2)
  })

  it("a fresh document ('ready') drops the previous document's channels and target cache", async () => {
    const h = makeBridge()
    h.send({ type: 'realtime:subscribe', channel: 'ticks' })
    await vi.waitFor(() => expect(acquireSpy).toHaveBeenCalledTimes(1))

    h.send({ type: 'ready' })
    expect(releaseSpy).toHaveBeenCalledTimes(1)
    h.send({ type: 'app:request', reqId: 1, method: 'target' })
    await h.reply('app:response', 1)
    expect(postsTo('/api/widgets/apps/resolve')).toHaveLength(2)
  })
})
