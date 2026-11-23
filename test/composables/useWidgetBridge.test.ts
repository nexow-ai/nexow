import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { useWidgetBridge } from '~/composables/widgets/useWidgetBridge'
import { widgetTheme } from '~/widgets/theme'
import { setPremiumTier } from '~/billing/entitlements'
import { mobileTokenOwner } from '~/widgets/dataCollab/mobile'
import { indexedDbJournalStorage } from '~/widgets/mobilePersistence/indexedDb'
import { getWidgetState } from '~/widgets/db'
import type { PersistenceSnapshot } from '~/widgets/mobilePersistence/journal'

const sharedStatus = ref<PersistenceSnapshot>({ status: 'pending' })

const { persistenceLoader } = vi.hoisted(() => ({ persistenceLoader: vi.fn() }))
vi.mock('~/widgets/loadPersistence', () => ({ loadPrivateWidgetPersistence: persistenceLoader }))

const { sharedRuntime } = vi.hoisted(() => ({ sharedRuntime: {
  bound: false,
  writeState: vi.fn(async (_state: Record<string, unknown>) => {}),
  store: vi.fn(async (_method: string, _key: string, _value?: unknown): Promise<unknown> => true),
  beginFrame: vi.fn()
} }))
vi.mock('~/composables/collab/useWidgetDataRuntime', () => ({
  useWidgetDataRuntime: () => ({
    beginFrame: sharedRuntime.beginFrame, isBound: () => sharedRuntime.bound, usesSharedFrame: () => sharedRuntime.bound, isGuest: () => false,
    state: async () => ({}), writeState: sharedRuntime.writeState, store: sharedRuntime.store,
    drain: async () => {}, dispose: () => {}, setPaused: () => {},
    checkpoint: async () => ({ durable: true, status: 'saved' }), persistenceStatus: () => ({ ...sharedStatus.value }),
    retryPersistence: async () => {}, resolvePersistence: async () => {}
  })
}))

// The bridge resolves data requests through useConnections; stub it so the tests
// stay focused on the message dispatch + host handshake (no real providers).
// runtimeConnFor returns a dummy connection so resolve() doesn't reject a keyed
// provider before a subscribe reaches the hub.
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({
    connections: { value: {} },
    ensureLoaded: async () => {},
    runtimeConnFor: () => ({ providerId: 'binance', apiKey: 'k' })
  })
}))

// Hoisted so the repl-mode cases can assert these are NOT called: a Terminal
// frame must not stand in for the widget on any shared registry.
const { connClearSpy, dataCallRecordSpy } = vi.hoisted(() => ({
  connClearSpy: vi.fn(),
  dataCallRecordSpy: vi.fn()
}))
vi.mock('~/composables/widgets/useWidgetConnections', () => ({
  useWidgetConnections: () => ({
    record: vi.fn(),
    clear: connClearSpy
  })
}))

vi.mock('~/composables/widgets/useWidgetDataCalls', () => ({
  useWidgetDataCalls: () => ({ record: dataCallRecordSpy, list: () => [], clear: vi.fn() })
}))

const { widgetStates } = vi.hoisted(() => ({ widgetStates: new Map<string, Record<string, unknown>>() }))
vi.mock('~/widgets/db', () => ({
  getWidgetState: vi.fn(async (id: string) => widgetStates.get(id) ?? {}),
  setWidgetState: vi.fn(async (id: string, state: Record<string, unknown>) => {
    widgetStates.set(id, state)
  })
}))

// Mock the data hub so a subscribe never opens a real WebSocket/poll; capture the
// hub calls + hand back a controllable unsubscribe so pause/resume can be asserted.
const { hubSubscribeSpy, hubUnsub } = vi.hoisted(() => ({ hubSubscribeSpy: vi.fn(), hubUnsub: vi.fn() }))
vi.mock('~/connections/dataHub', () => ({
  hubSubscribe: (...args: unknown[]) => {
    hubSubscribeSpy(...args)
    return hubUnsub
  },
  hubHistory: vi.fn(async () => [])
}))

// The bridge also registers with the inter-widget routing hub; stub it so these
// tests don't pull in the Links store / fetch.
// registerBridge hands back the fn that releases THIS frame — a widget can be mounted
// in more than one place, so a frame is dropped by identity rather than by widget id.
const { registerBridgeSpy, unregisterBridgeSpy, releaseFrameSpy } = vi.hoisted(() => {
  const releaseFrameSpy = vi.fn()
  return {
    releaseFrameSpy,
    registerBridgeSpy: vi.fn(() => releaseFrameSpy),
    unregisterBridgeSpy: vi.fn()
  }
})
vi.mock('~/composables/links/useWidgetBus', () => ({
  useWidgetBus: () => ({
    registerBridge: registerBridgeSpy,
    unregisterBridge: unregisterBridgeSpy,
    registerLink: vi.fn(),
    unregisterLink: vi.fn(),
    publish: vi.fn(),
    emitFromLink: vi.fn()
  })
}))

function makeBridge(extra: { onOpenSite?: (p: unknown) => void; onPersistenceChange?: (snapshot: PersistenceSnapshot) => void; inertEmbeds?: boolean; mode?: 'widget' | 'repl'; widgetId?: () => string; mobileToken?: () => string | null; mobileOwnerId?: string; mobileWriteGate?: () => Promise<void> | null } = {}) {
  const initialWidgetId = extra.mobileToken ? crypto.randomUUID() : 'w1'
  const widgetId = extra.widgetId ?? (() => initialWidgetId)
  const win = { postMessage: vi.fn() }
  const iframe = {
    contentWindow: win,
    getBoundingClientRect: () => ({ left: 10, top: 20 })
  } as unknown as HTMLIFrameElement
  const cb = {
    onContextMenu: vi.fn(),
    onFocus: vi.fn(),
    onShortcutKey: vi.fn(),
    onLog: vi.fn(),
    onEmbed: vi.fn()
  }
  const bridge = useWidgetBridge({
    iframe: () => iframe,
    widgetId,
    files: () => [{ path: 'index.js', code: 'CODE' }],
    theme: () => widgetTheme(false),
    ...cb,
    ...(extra.onPersistenceChange ? { onPersistenceChange: extra.onPersistenceChange } : {}),
    ...(extra.mobileToken ? {
      mobileAuthToken: extra.mobileToken,
      initialState: () => ({}), initialStoreItems: () => [],
      mobilePersistenceSeed: () => ({ ownerId: extra.mobileOwnerId ?? mobileTokenOwner(extra.mobileToken!()) ?? '', persistenceLoaded: true as const, stateRevision: null, storeRevisions: {} })
    } : {}),
    ...(extra.mobileWriteGate ? { mobileWriteGate: extra.mobileWriteGate } : {}),
    ...(extra.onOpenSite ? { onOpenSite: extra.onOpenSite as never } : {}),
    ...(extra.inertEmbeds ? { inertEmbeds: () => true } : {}),
    ...(extra.mode ? { mode: () => extra.mode as 'widget' | 'repl' } : {})
  })
  const evt = (data: unknown) => ({ source: win, data }) as unknown as MessageEvent
  return { bridge, win, cb, evt, get widgetId() { return widgetId() } }
}
const tokenFor = (owner: string, generation = 1) => `header.${btoa(JSON.stringify({ sub: owner, generation }))}.signature`
async function hydrate(current: ReturnType<typeof makeBridge>) {
  current.bridge.onMessage(current.evt({ __nexow: true, type: 'ready' }))
  await vi.waitFor(() => expect(current.win.postMessage.mock.calls.some(([message]) => message.type === 'init' && !message.linkError)).toBe(true))
}

describe('useWidgetBridge', () => {
  it.each(['put', 'delete'] as const)('durably finishes an accepted %s for its original widget before hydrating another identity', async method => {
    const originalWidgetId = crypto.randomUUID(), nextWidgetId = crypto.randomUUID()
    const widgetId = ref(originalWidgetId)
    const current = makeBridge({ widgetId: () => widgetId.value, mobileToken: () => tokenFor('owner-a') })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let held = false
    let restoreWrite: (() => void) | undefined
    try {
      await hydrate(current)
      if (method === 'delete') {
        current.bridge.onMessage(current.evt({ __nexow: true, type: 'store:request', reqId: 1, method: 'put', key: 'task', value: { text: 'before deletion' } }))
        await current.bridge.checkpoint()
      }
      const compareAndSet = indexedDbJournalStorage.compareAndSet.bind(indexedDbJournalStorage)
      const write = vi.spyOn(indexedDbJournalStorage, 'compareAndSet').mockImplementation(async (owner, id, sequence, record) => {
        if (id === originalWidgetId && record.documents['store:task']?.pending.length && !held) {
          held = true
          await gate
        }
        return compareAndSet(owner, id, sequence, record)
      })
      restoreWrite = () => { write.mockRestore() }
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'store:request', reqId: 2, method, key: 'task', value: { text: 'accepted for original widget' } }))
      widgetId.value = nextWidgetId
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'ready' }))
      await vi.waitFor(() => expect(held).toBe(true))
      expect(current.win.postMessage.mock.calls.filter(([message]) => message.type === 'init')).toHaveLength(1)
      expect(await indexedDbJournalStorage.read('owner-a', nextWidgetId)).toBeNull()
      release()
      await vi.waitFor(() => expect(current.win.postMessage.mock.calls.filter(([message]) => message.type === 'init' && !message.linkError)).toHaveLength(2))
      await current.bridge.checkpoint()
      const original = await indexedDbJournalStorage.read('owner-a', originalWidgetId)
      expect(original?.documents['store:task']).toMatchObject(method === 'put'
        ? { deleted: false, value: { text: 'accepted for original widget' } }
        : { deleted: true, value: null })
      expect((await indexedDbJournalStorage.read('owner-a', nextWidgetId))?.documents).not.toHaveProperty('store:task')
      expect(current.win.postMessage.mock.calls.some(([message]) => message.type === 'store:response' && message.reqId === 2)).toBe(false)
    } finally { release(); restoreWrite?.(); current.bridge.dispose() }
  })

  it('finishes an accepted shared store write before a new document resets its runtime', async () => {
    sharedRuntime.bound = true
    const current = makeBridge()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    sharedRuntime.store.mockImplementationOnce(async () => { await gate; return true })
    try {
      await hydrate(current)
      expect(sharedRuntime.beginFrame).toHaveBeenCalledTimes(1)
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'store:request', reqId: 1, method: 'put', key: 'task', value: { done: true } }))
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'ready' }))
      await vi.waitFor(() => expect(sharedRuntime.store).toHaveBeenCalledWith('put', 'task', { done: true }))
      expect(sharedRuntime.beginFrame).toHaveBeenCalledTimes(1)
      release()
      await vi.waitFor(() => expect(sharedRuntime.beginFrame).toHaveBeenCalledTimes(2))
      expect(current.win.postMessage.mock.calls.some(([message]) => message.type === 'store:response' && message.reqId === 1)).toBe(false)
    } finally { release(); current.bridge.dispose() }
  })

  it('includes store writes waiting behind the native resume gate in its sharing barrier', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const fetcher = vi.fn(async (_path: string, options: { body: { operationId: string } }) => ({ result: true, operationId: options.body.operationId, revision: '2026-11-16T12:00:00.000001Z' }))
    vi.stubGlobal('$fetch', fetcher)
    const current = makeBridge({ mobileToken: () => tokenFor('owner-a'), mobileWriteGate: () => gate })
    try {
      await hydrate(current)
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'store:request', reqId: 1, method: 'put', key: 'todo', value: {done: false} }))
      let complete = false
      const barrier = current.bridge.flushPending().then(() => { complete = true })
      await current.bridge.checkpoint()
      expect(fetcher).not.toHaveBeenCalled(); expect(complete).toBe(false)
      release(); await barrier
      expect(fetcher).toHaveBeenCalledTimes(1); expect(complete).toBe(true)
    } finally { current.bridge.dispose(); vi.unstubAllGlobals() }
  })

  it('retains a failed key across an unrelated successful save, until that key is retried', async () => {
    // A network failure is retried automatically by the durable outbox. A
    // definitive validation refusal stays visible until that key is retried.
    let sent = 0
    const fetcher = vi.fn(async (_path: string, options: { body: { operationId: string } }) => {
      if (++sent === 1) throw { statusCode: 400 }
      return { result: true, operationId: options.body.operationId, revision: `2026-11-16T12:00:00.00000${sent}Z` }
    })
    vi.stubGlobal('$fetch', fetcher)
    const current = makeBridge({ mobileToken: () => tokenFor('owner-a') })
    const put = (key: string, reqId: number) => current.bridge.onMessage(current.evt({ __nexow: true, type: 'store:request', reqId, method:'put',key,value:{text:key} }))
    try {
      await hydrate(current)
      put('a',1)
      await expect(current.bridge.flushPending()).rejects.toThrow('could not accept')
      put('b',2)
      await expect(current.bridge.flushPending()).rejects.toThrow('could not accept')
      put('a',3)
      await expect(current.bridge.flushPending()).resolves.toBeUndefined()
      expect(fetcher).toHaveBeenCalledTimes(3)
    } finally { current.bridge.dispose(); vi.unstubAllGlobals() }
  })

  it('does not send a gated private write under the account that replaced its caller', async () => {
    const token = ref<string | null>(tokenFor('owner-a')); let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const fetcher = vi.fn(async () => ({ result: true })); vi.stubGlobal('$fetch', fetcher)
    const current = makeBridge({mobileToken:()=>token.value,mobileWriteGate:()=>gate})
    try {
      await hydrate(current)
      current.bridge.onMessage(current.evt({__nexow:true,type:'store:request',reqId:1,method:'put',key:'a',value:'private'}))
      const barrier = current.bridge.flushPending()
      const rejected = expect(barrier).rejects.toThrow('account changed')
      await current.bridge.checkpoint()
      token.value=tokenFor('owner-b'); release()
      await rejected
      expect(fetcher).not.toHaveBeenCalled()
    } finally { current.bridge.dispose(); vi.unstubAllGlobals() }
  })
  it('invalidates gated writes across A to B to A without treating a token refresh as an account switch', async () => {
    const token = ref(tokenFor('owner-a')); let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const fetcher = vi.fn(async () => ({ result: true })); vi.stubGlobal('$fetch', fetcher)
    const current = makeBridge({mobileToken:()=>token.value,mobileWriteGate:()=>gate})
    try {
      await hydrate(current)
      current.bridge.onMessage(current.evt({__nexow:true,type:'store:request',reqId:1,method:'put',key:'a',value:'private'}))
      const barrier = current.bridge.flushPending()
      const rejected = expect(barrier).rejects.toThrow('account changed')
      await current.bridge.checkpoint()
      token.value=tokenFor('owner-b'); token.value=tokenFor('owner-a',2); release()
      await rejected
      expect(fetcher).not.toHaveBeenCalled()
    } finally { current.bridge.dispose(); vi.unstubAllGlobals() }
  })
  it('uses a refreshed token for the same owner without dropping saved changes', async () => {
    const token = ref(tokenFor('owner-a')); let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const fetcher = vi.fn(async (_path: string, options: { body: { operationId: string }; headers: { authorization: string } }) => {
      expect(options.headers.authorization).toBe(`Bearer ${tokenFor('owner-a', 2)}`)
      return { operationId: options.body.operationId, revision: '2026-11-16T12:00:00.000001Z' }
    })
    vi.stubGlobal('$fetch', fetcher)
    const current = makeBridge({ mobileToken: () => token.value, mobileWriteGate: () => gate })
    try {
      await hydrate(current)
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'state:set', state: { draft: 'still here' } }))
      await current.bridge.checkpoint()
      const syncing = current.bridge.flushPending()
      token.value = tokenFor('owner-a', 2)
      release()
      await syncing
      expect(fetcher).toHaveBeenCalledTimes(1)
    } finally { current.bridge.dispose(); vi.unstubAllGlobals() }
  })

  it('blocks a replaced account’s still-mounted iframe until a new document is hydrated', async () => {
    const token = ref(tokenFor('owner-a'))
    const current = makeBridge({ mobileToken: () => token.value })
    try {
      await hydrate(current)
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'state:set', state: { draft: 'private A' } }))
      await current.bridge.checkpoint()
      token.value = tokenFor('owner-b')
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'state:set', state: { draft: 'A must not enter B' } }))
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'ready' }))
      await Promise.resolve()
      expect(await indexedDbJournalStorage.read('owner-b', current.widgetId)).toBeNull()
      expect((await indexedDbJournalStorage.read('owner-a', current.widgetId))?.documents.state?.value).toEqual({ draft: 'private A' })
      expect(current.win.postMessage.mock.calls.filter(([message]) => message.type === 'init')).toHaveLength(1)
    } finally { current.bridge.dispose() }
  })

  it('keeps an offline native frame writable when the same owner reconnects with a token', async () => {
    const token = ref<string | null>(null)
    const fetcher = vi.fn(async (_path: string, options: { body: { operationId: string; state: unknown }; headers: { authorization: string } }) => {
      expect(options.headers.authorization).toBe(`Bearer ${tokenFor('owner-a')}`)
      expect(options.body.state).toEqual({ draft: 'edited after reconnect' })
      return { operationId: options.body.operationId, revision: '2026-11-16T12:00:00.000001Z' }
    })
    vi.stubGlobal('$fetch', fetcher)
    const current = makeBridge({ mobileToken: () => token.value, mobileOwnerId: 'owner-a' })
    try {
      await hydrate(current)
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'state:set', state: { draft: 'edited offline' } }))
      expect(await current.bridge.checkpoint()).toMatchObject({ durable: true, status: 'pending' })
      token.value = tokenFor('owner-a')
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'state:set', state: { draft: 'edited after reconnect' } }))
      await current.bridge.flushPending()
      expect(fetcher).toHaveBeenCalledTimes(1)
    } finally { current.bridge.dispose(); vi.unstubAllGlobals() }
  })
  let h: ReturnType<typeof makeBridge>
  beforeEach(() => {
    persistenceLoader.mockReset().mockImplementation(() => import('~/widgets/mobilePersistence/client'))
    sharedRuntime.bound = false
    sharedStatus.value = { status: 'pending', message: 'Loading shared data' }
    sharedRuntime.writeState.mockClear()
    sharedRuntime.store.mockReset().mockResolvedValue(true)
    sharedRuntime.beginFrame.mockClear()
    widgetStates.clear()
    // Web embeds are a paid rung; most cases here are about message dispatch, not
    // the paywall, so start entitled. The gate has its own test below.
    setPremiumTier('supporter')
    h = makeBridge()
  })
  afterEach(() => h.bridge.dispose())

  it('forwards shared conflicts to the recovery UI and releases its status observer on disposal', async () => {
    sharedRuntime.bound = true
    const changed = vi.fn()
    const current = makeBridge({ onPersistenceChange: changed })
    try {
      await hydrate(current)
      sharedStatus.value = { status: 'conflict', message: 'Your shared edits are kept locally' }
      await nextTick()
      expect(changed).toHaveBeenLastCalledWith({ status: 'conflict', message: 'Your shared edits are kept locally' })
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'state:set', state: { sharedDraft: 'preserved' } }))
      await current.bridge.flushPending()
      expect(sharedRuntime.writeState).toHaveBeenCalledWith({ sharedDraft: 'preserved' })
      expect(widgetStates.size).toBe(0)
      current.bridge.dispose()
      changed.mockClear()
      sharedStatus.value = { status: 'saved' }
      await nextTick()
      expect(changed).not.toHaveBeenCalled()
    } finally { current.bridge.dispose() }
  })

  it('keeps unrelated shared loading or conflict state out of a private widget recovery UI', async () => {
    const changed = vi.fn()
    const current = makeBridge({ mobileToken: () => tokenFor('private-status-owner'), onPersistenceChange: changed })
    try {
      await hydrate(current)
      changed.mockClear()
      sharedStatus.value = { status: 'conflict', message: 'Another session changed' }
      await nextTick()
      expect(changed).not.toHaveBeenCalled()
      expect(await current.bridge.checkpoint()).toMatchObject({ durable: true, status: 'saved' })
    } finally { current.bridge.dispose() }
  })

  it('waits for the private persistence module before boot or a durable checkpoint, then saves through its captured client', async () => {
    let finish!: (value: typeof import('~/widgets/mobilePersistence/client')) => void
    persistenceLoader.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const id = crypto.randomUUID()
    const delayed = makeBridge({ widgetId: () => id, mobileToken: () => tokenFor('owner-lazy') })
    try {
      delayed.bridge.onMessage(delayed.evt({ __nexow: true, type: 'ready' }))
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      expect(delayed.win.postMessage.mock.calls.some(([message]) => message.type === 'init')).toBe(false)
      await expect(delayed.bridge.checkpoint()).rejects.toThrow('still loading')
      finish(await import('~/widgets/mobilePersistence/client'))
      await vi.waitFor(() => expect(delayed.win.postMessage.mock.calls.some(([message]) => message.type === 'init' && !message.linkError)).toBe(true))
      delayed.bridge.onMessage(delayed.evt({ __nexow: true, type: 'state:set', state: { input: 'accepted after hydration', enabled: false } }))
      expect(await delayed.bridge.checkpoint()).toMatchObject({ durable: true, status: 'pending' })
      expect((await indexedDbJournalStorage.read('owner-lazy', id))!.documents.state!.value).toEqual({ input: 'accepted after hydration', enabled: false })
    } finally { delayed.bridge.dispose() }
  })

  it('discards a delayed private module result across widget and owner A → B → A transitions', async () => {
    let finish!: (value: typeof import('~/widgets/mobilePersistence/client')) => void
    persistenceLoader.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const id = crypto.randomUUID(), widgetId = ref<string>(id), token = ref(tokenFor('owner-lazy-a'))
    const current = makeBridge({ widgetId: () => widgetId.value, mobileToken: () => token.value })
    try {
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'ready' }))
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      widgetId.value = 'other-widget'; widgetId.value = id
      token.value = tokenFor('owner-lazy-b'); token.value = tokenFor('owner-lazy-a', 2)
      finish(await import('~/widgets/mobilePersistence/client'))
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(current.win.postMessage.mock.calls.some(([message]) => message.type === 'init')).toBe(false)
      expect(await indexedDbJournalStorage.read('owner-lazy-a', id)).toBeNull()
      expect(await indexedDbJournalStorage.read('owner-lazy-b', id)).toBeNull()
    } finally { current.bridge.dispose() }
  })

  it('retries a failed private module import without booting defaults or claiming a saved checkpoint', async () => {
    persistenceLoader.mockRejectedValueOnce(new Error('Persistence chunk unavailable'))
    const current = makeBridge({ mobileToken: () => tokenFor('owner-lazy-retry') })
    try {
      current.bridge.onMessage(current.evt({ __nexow: true, type: 'ready' }))
      await vi.waitFor(() => expect(current.win.postMessage.mock.calls.some(([message]) => message.type === 'init' && String(message.linkError).includes('Persistence chunk unavailable'))).toBe(true))
      await expect(current.bridge.checkpoint()).rejects.toThrow('Persistence chunk unavailable')
      await hydrate(current)
      expect(persistenceLoader).toHaveBeenCalledTimes(2)
      expect(await current.bridge.checkpoint()).toMatchObject({ durable: true, status: 'saved' })
    } finally { current.bridge.dispose() }
  })

  it('audits the live iframe without confusing audit options with bridge options', async () => {
    for (const options of [undefined, { audit: true }]) {
      const pending = h.bridge.perfProbe(options)
      const request = h.win.postMessage.mock.calls.at(-1)![0] as { reqId: number, audit: boolean }
      expect(request.audit).toBe(options?.audit === true)
      h.bridge.onMessage(h.evt({ __nexow: true, type: 'perf:result', reqId: request.reqId, sample: { rendered: true, domNodes: 12 } }))
      expect(await pending).toMatchObject({ rendered: true, domNodes: 12 })
    }
    h.bridge.dispose()
  })

  it('ignores messages from a foreign source', () => {
    h.bridge.onMessage({ source: {}, data: { __nexow: true, type: 'focus' } } as MessageEvent)
    expect(h.cb.onFocus).not.toHaveBeenCalled()
  })

  it('ignores non-nexow messages', () => {
    h.bridge.onMessage(h.evt({ type: 'focus' }))
    expect(h.cb.onFocus).not.toHaveBeenCalled()
  })

  it('boots the widget on the ready handshake (with restored state)', async () => {
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'ready' }))
    // The init post is deferred by the (async) persisted-state read.
    await vi.waitFor(() =>
      expect(h.win.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          __nexow: true,
          type: 'init',
          // The frame receives a linked module URL, never raw source — and a one-file
          // widget carries no import map, so its boot path is unchanged.
          entryUrl: expect.stringContaining('data:text/javascript'),
          theme: widgetTheme(false),
          state: {}
        }),
        '*'
      )
    )
  })

  it('does not acknowledge a checkpoint while the initial host state read is pending', async () => {
    let finish!: (state: Record<string, unknown>) => void
    vi.mocked(getWidgetState).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'ready' }))
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    await expect(h.bridge.checkpoint()).rejects.toThrow('still loading')
    expect(h.win.postMessage.mock.calls.some(([message]) => message.type === 'init')).toBe(false)
    finish({ draft: 'saved before this launch' })
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init', state: { draft: 'saved before this launch' } }), '*'))
    expect(await h.bridge.checkpoint()).toMatchObject({ durable: true, status: 'saved' })
  })

  it('reports a failed state read without booting empty defaults', async () => {
    vi.mocked(getWidgetState).mockRejectedValueOnce(new Error('State unavailable'))
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'ready' }))
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init', linkError: expect.stringContaining('State unavailable') }), '*'))
    const message = h.win.postMessage.mock.calls.find(([value]) => value.type === 'init')![0]
    expect(message).not.toHaveProperty('state')
    expect(message).not.toHaveProperty('entryUrl')
    expect(widgetStates.size).toBe(0)
  })

  it('seeds ctx.user (null when signed out) and an absolute appOrigin on init', async () => {
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'ready' }))
    await vi.waitFor(() =>
      expect(h.win.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          __nexow: true,
          type: 'init',
          user: null,
          appOrigin: expect.any(String)
        }),
        '*'
      )
    )
  })

  it('persists widget state from a state:set message (flushed on dispose)', async () => {
    const { getWidgetState } = await import('~/widgets/db')
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'state:set', state: { symbol: 'ETHUSDT' } }))
    // Debounced — flush it immediately by disposing the bridge.
    h.bridge.dispose()
    await vi.waitFor(async () => expect(await getWidgetState('w1')).toEqual({ symbol: 'ETHUSDT' }))
  })

  it('keeps a mobile/unattached-tab personal edit when the owner writes shared state', async () => {
    widgetStates.set('w1', { todos: ['Personal edit from mobile'] })
    sharedRuntime.bound = true
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'state:set', state: { todos: ['Shared guest edit'] } }))
    h.bridge.dispose()
    await vi.waitFor(() => expect(sharedRuntime.writeState).toHaveBeenCalledWith({ todos: ['Shared guest edit'] }))
    expect(widgetStates.get('w1')).toEqual({ todos: ['Personal edit from mobile'] })
  })

  it('keeps the shared destination of a pending debounce when the session binding disappears', async () => {
    widgetStates.set('w1', { todos: ['Personal concurrent edit'] })
    sharedRuntime.bound = true
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'state:set', state: { todos: ['Old shared frame edit'] } }))
    sharedRuntime.bound = false
    h.bridge.dispose()
    await vi.waitFor(() => expect(sharedRuntime.writeState).toHaveBeenCalledWith({ todos: ['Old shared frame edit'] }))
    expect(widgetStates.get('w1')).toEqual({ todos: ['Personal concurrent edit'] })
  })

  it('offsets forwarded contextmenu coords by the iframe rect', () => {
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'contextmenu', x: 5, y: 6 }))
    expect(h.cb.onContextMenu).toHaveBeenCalledWith({ x: 15, y: 26 })
  })

  it('maps a site:open link rect out of the iframe into viewport coords', () => {
    const onOpenSite = vi.fn()
    const b = makeBridge({ onOpenSite })
    b.bridge.onMessage(b.evt({
      __nexow: true, type: 'site:open', href: '/alice', text: 'Alice', x: 5, y: 6, w: 100, h: 20, alt: false
    }))
    expect(onOpenSite).toHaveBeenCalledWith({
      href: '/alice', text: 'Alice', alt: false, rect: { x: 15, y: 26, w: 100, h: 20 }
    })
  })

  it('drops site:open when the host has no writable canvas', () => {
    // No onOpenSite at all — public post/profile routes, thumbnail stage. Must not
    // throw; links there stay as inert as they were before interception existed.
    expect(() => h.bridge.onMessage(h.evt({
      __nexow: true, type: 'site:open', href: 'https://example.com', x: 1, y: 1, w: 10, h: 10
    }))).not.toThrow()

    // ...and an inert-embed host (feed preview) is refused even with a callback.
    const onOpenSite = vi.fn()
    const inert = makeBridge({ onOpenSite, inertEmbeds: true })
    inert.bridge.onMessage(inert.evt({
      __nexow: true, type: 'site:open', href: 'https://example.com', x: 1, y: 1, w: 10, h: 10
    }))
    expect(onOpenSite).not.toHaveBeenCalled()
  })

  it('forwards focus, shortcut keys and log/error', () => {
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'focus' }))
    expect(h.cb.onFocus).toHaveBeenCalled()

    h.bridge.onMessage(h.evt({ __nexow: true, type: 'keydown', key: ']', code: 'BracketRight', altKey: true, shiftKey: false, metaKey: false, ctrlKey: false }))
    expect(h.cb.onShortcutKey).toHaveBeenCalledWith(expect.objectContaining({ key: ']', code: 'BracketRight', altKey: true }))

    h.bridge.onMessage(h.evt({ __nexow: true, type: 'log', level: 'warn', message: 'hi' }))
    expect(h.cb.onLog).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: 'hi' }))

    h.bridge.onMessage(h.evt({ __nexow: true, type: 'error', message: 'boom' }))
    expect(h.cb.onLog).toHaveBeenCalledWith(expect.objectContaining({ level: 'error', message: 'boom' }))
  })

  it('forwards valid media embeds and clears the host embed after invalid URLs', async () => {
    h.bridge.onMessage(h.evt({
      __nexow: true,
      type: 'embed:request',
      reqId: 1,
      method: 'media',
      params: { url: 'https://youtu.be/M7lc1UVf-VE', title: 'Demo' }
    }))

    await vi.waitFor(() => expect(h.cb.onEmbed).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'iframe',
      provider: 'youtube',
      url: expect.stringContaining('/embed/M7lc1UVf-VE')
    })))
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ __nexow: true, type: 'embed:response', reqId: 1, result: expect.any(Object) }),
      '*'
    ))

    h.bridge.onMessage(h.evt({
      __nexow: true,
      type: 'embed:request',
      reqId: 2,
      method: 'media',
      params: { url: 'https://example.com/not-a-video' }
    }))

    await vi.waitFor(() => expect(h.cb.onEmbed).toHaveBeenLastCalledWith(null))
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ __nexow: true, type: 'embed:response', reqId: 2, error: expect.stringContaining('not an embeddable media source') }),
      '*'
    ))
  })

  it('forwards regular page URLs through the web embed method', async () => {
    h.bridge.onMessage(h.evt({
      __nexow: true,
      type: 'embed:request',
      reqId: 3,
      method: 'web',
      params: { url: 'https://tvgd.roundshot.com/bretaye/#/', title: 'Villars livecam' }
    }))

    await vi.waitFor(() => expect(h.cb.onEmbed).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'iframe',
      provider: 'web',
      url: 'https://tvgd.roundshot.com/bretaye/#/',
      sandbox: expect.stringContaining('allow-scripts')
    })))
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ __nexow: true, type: 'embed:response', reqId: 3, result: expect.any(Object) }),
      '*'
    ))
  })

  it('refuses a web embed for an account that has not bought one', async () => {
    // `ctx.embed.web` is a door of its own: without this, "embed https://…" typed into
    // a widget's composer would hand a free account the whole feature. The refusal
    // reaches the widget as an ordinary rejected promise, so its own catch renders the
    // reason in the box — and the host embed is cleared rather than left half-open.
    setPremiumTier('free')
    h = makeBridge()

    h.bridge.onMessage(h.evt({
      __nexow: true,
      type: 'embed:request',
      reqId: 4,
      method: 'web',
      params: { url: 'https://example.com/' }
    }))

    await vi.waitFor(() => expect(h.cb.onEmbed).toHaveBeenLastCalledWith(null))
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        __nexow: true,
        type: 'embed:response',
        reqId: 4,
        error: expect.stringContaining('Lite')
      }),
      '*'
    ))
  })

  it('leaves media and camera embeds free', async () => {
    // Only `provider: 'web'` is the paid product. A chart with a YouTube explainer in
    // it, or a widget showing the device camera, is not something anyone bought.
    setPremiumTier('free')
    h = makeBridge()

    h.bridge.onMessage(h.evt({
      __nexow: true,
      type: 'embed:request',
      reqId: 5,
      method: 'media',
      params: { url: 'https://www.youtube.com/watch?v=M7lc1UVf-VE' }
    }))

    await vi.waitFor(() => expect(h.cb.onEmbed).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'youtube'
    })))
  })

  it('forwards local camera embeds through the camera embed method', async () => {
    h.bridge.onMessage(h.evt({
      __nexow: true,
      type: 'embed:request',
      reqId: 33,
      method: 'camera',
      params: { title: 'User camera', facingMode: 'user' }
    }))

    await vi.waitFor(() => expect(h.cb.onEmbed).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'camera',
      provider: 'device',
      url: 'device:camera',
      title: 'User camera',
      facingMode: 'user'
    })))
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ __nexow: true, type: 'embed:response', reqId: 33, result: expect.any(Object) }),
      '*'
    ))
  })

  it('marks web embeds as blocked when the server preflight detects frame policy', async () => {
    const g = globalThis as Record<string, unknown>
    const previousWindow = g.window
    const previousFetch = g.fetch
    g.window = {}
    g.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        finalUrl: 'https://www.forexfactory.com/',
        embeddable: false,
        block: {
          reason: 'frame-ancestors',
          message: 'This site blocks browser embeds with its Content Security Policy.',
          header: 'content-security-policy',
          headerValue: "frame-ancestors 'self'"
        }
      })
    }))
    try {
      h.bridge.onMessage(h.evt({
        __nexow: true,
        type: 'embed:request',
        reqId: 4,
        method: 'web',
        params: { url: 'https://www.forexfactory.com/', title: 'Forex Factory Calendar' }
      }))

      await vi.waitFor(() => expect(h.cb.onEmbed).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'web',
        blocked: expect.objectContaining({ reason: 'frame-ancestors' })
      })))
      expect(g.fetch).toHaveBeenCalledWith('/api/embeds/web/check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://www.forexfactory.com/' })
      })
    } finally {
      if (previousWindow === undefined) delete g.window
      else g.window = previousWindow
      if (previousFetch === undefined) delete g.fetch
      else g.fetch = previousFetch
    }
  })

  it('keeps rendering a browser iframe when web preflight is not available', async () => {
    h.bridge.onMessage(h.evt({
      __nexow: true,
      type: 'embed:request',
      reqId: 5,
      method: 'web',
      params: { url: 'https://example.com/', title: 'Example' }
    }))

    await vi.waitFor(() => expect(h.cb.onEmbed).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'web',
      url: 'https://example.com/'
    })))
    expect(h.cb.onEmbed).toHaveBeenCalledWith(expect.not.objectContaining({
      blocked: expect.anything()
    }))
  })
  describe('data pause/resume (off-screen freeze)', () => {
    beforeEach(() => {
      hubSubscribeSpy.mockClear()
      hubUnsub.mockClear()
    })

    // data:subscribe now awaits connectionsReady() before resolving (the fresh-tab
    // race fix), so the hub opens on a following microtask — flush it before asserting.
    const subscribe = async (subId = 1) => {
      h.bridge.onMessage(h.evt({ __nexow: true, type: 'data:subscribe', subId, params: { symbol: 'BTCUSDT', interval: '1h' } }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    it('opens one hub subscription per subscribe and tears it down on pause', async () => {
      await subscribe(1)
      expect(hubSubscribeSpy).toHaveBeenCalledTimes(1)
      h.bridge.pauseData()
      expect(hubUnsub).toHaveBeenCalledTimes(1)
    })

    it('re-subscribes and signals the widget (data:resume) on resume', async () => {
      await subscribe(1)
      h.bridge.pauseData()
      hubSubscribeSpy.mockClear()

      h.bridge.resumeData()
      expect(hubSubscribeSpy).toHaveBeenCalledTimes(1) // re-opened
      expect(h.win.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ __nexow: true, type: 'data:resume' }),
        '*'
      )
    })

    it('does not open an upstream for a subscribe that arrives while paused', async () => {
      h.bridge.pauseData()
      await subscribe(1)
      expect(hubSubscribeSpy).not.toHaveBeenCalled()

      h.bridge.resumeData()
      expect(hubSubscribeSpy).toHaveBeenCalledTimes(1)
    })

    // Mounted ahead of being seen: the frame waits, the data does not.
    it('a held frame opens its upstream now and is released without a resume', async () => {
      h.bridge.holdFrame(true)
      expect(h.win.postMessage).toHaveBeenCalledWith(expect.objectContaining({ __nexow: true, type: 'frame:hold' }), '*')
      await subscribe(1)
      expect(hubSubscribeSpy).toHaveBeenCalledTimes(1)
      h.win.postMessage.mockClear()
      h.bridge.holdFrame(false)
      expect(h.win.postMessage).toHaveBeenCalledWith(expect.objectContaining({ __nexow: true, type: 'frame:release' }), '*')
      expect(h.win.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'data:resume' }), '*')
      expect(hubSubscribeSpy).toHaveBeenCalledTimes(1)
    })

    it('holds a document that boots after the hold, before its code runs', () => {
      h.bridge.holdFrame(true)
      h.win.postMessage.mockClear()
      h.bridge.onMessage(h.evt({ __nexow: true, type: 'ready' }))
      const types = h.win.postMessage.mock.calls.map(([m]) => (m as { type: string }).type)
      expect(types).toContain('frame:hold')
      expect(types.indexOf('frame:hold')).toBeLessThan(types.indexOf('init') === -1 ? Infinity : types.indexOf('init'))
    })

    it('a double pause/resume is idempotent', async () => {
      await subscribe(1)
      h.bridge.pauseData()
      h.bridge.pauseData()
      expect(hubUnsub).toHaveBeenCalledTimes(1)
      h.bridge.resumeData()
      h.bridge.resumeData()
      expect(hubSubscribeSpy).toHaveBeenCalledTimes(2) // initial + one re-open
    })
  })

  it('postTheme pushes the current theme to the live iframe as a theme:update', () => {
    h.bridge.postTheme()
    expect(h.win.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ __nexow: true, type: 'theme:update', theme: widgetTheme(false) }),
      '*'
    )
  })

  describe('capture (Download image)', () => {
    it('posts a capture:request and resolves on the matching capture:result', async () => {
      const p = h.bridge.capture({ pixelRatio: 2, backgroundColor: '#fff' })
      expect(h.win.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          __nexow: true,
          type: 'capture:request',
          reqId: 1,
          opts: { pixelRatio: 2, backgroundColor: '#fff' }
        }),
        '*'
      )
      h.bridge.onMessage(
        h.evt({ __nexow: true, type: 'capture:result', reqId: 1, dataUrl: 'data:image/png;base64,AAA', width: 100, height: 50 })
      )
      await expect(p).resolves.toEqual({ dataUrl: 'data:image/png;base64,AAA', width: 100, height: 50 })
    })

    it('rejects when the capture reports an error', async () => {
      const p = h.bridge.capture({ pixelRatio: 1 })
      h.bridge.onMessage(h.evt({ __nexow: true, type: 'capture:result', reqId: 1, error: 'tainted canvas' }))
      await expect(p).rejects.toThrow('tainted canvas')
    })

    it('rejects an in-flight capture when the bridge is disposed', async () => {
      const p = h.bridge.capture({ pixelRatio: 1 })
      h.bridge.dispose()
      await expect(p).rejects.toThrow('Widget closed')
    })
  })
})

describe('useWidgetBridge — Terminal (mode:"repl")', () => {
  beforeEach(() => {
    widgetStates.clear()
    setPremiumTier('supporter')
    registerBridgeSpy.mockClear()
    unregisterBridgeSpy.mockClear()
    releaseFrameSpy.mockClear()
    connClearSpy.mockClear()
    dataCallRecordSpy.mockClear()
  })

  /** Resolve one evaluate() by feeding back the reply the sandbox would send. */
  function replyTo(h: ReturnType<typeof makeBridge>, reqId: number, msg: Record<string, unknown>) {
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'eval:result', reqId, ...msg }))
  }

  it('posts eval:request and resolves on the matching reply', async () => {
    const h = makeBridge({ mode: 'repl' })
    const p = h.bridge.evaluate('1 + 1')
    expect(h.win.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ __nexow: true, type: 'eval:request', reqId: 1, source: '1 + 1' }),
      '*'
    )
    replyTo(h, 1, { ok: true, kind: 'number', value: '2' })
    await expect(p).resolves.toEqual({ ok: true, kind: 'number', value: '2' })
  })

  it('reports a throw as not ok', async () => {
    const h = makeBridge({ mode: 'repl' })
    const p = h.bridge.evaluate('boom')
    replyTo(h, 1, { ok: false, kind: 'error', value: 'ReferenceError: boom' })
    await expect(p).resolves.toMatchObject({ ok: false, value: 'ReferenceError: boom' })
  })

  it('falls back to object for an unrecognised kind', async () => {
    const h = makeBridge({ mode: 'repl' })
    const p = h.bridge.evaluate('x')
    replyTo(h, 1, { ok: true, kind: 'weird', value: '{}' })
    await expect(p).resolves.toMatchObject({ kind: 'object' })
  })

  it('ignores a reply for an unknown request id', async () => {
    const h = makeBridge({ mode: 'repl' })
    const p = h.bridge.evaluate('1')
    expect(() => replyTo(h, 999, { ok: true, value: 'x' })).not.toThrow()
    replyTo(h, 1, { ok: true, kind: 'number', value: '1' })
    await expect(p).resolves.toMatchObject({ value: '1' })
  })

  it('settles concurrent commands independently', async () => {
    const h = makeBridge({ mode: 'repl' })
    const a = h.bridge.evaluate('a')
    const b = h.bridge.evaluate('b')
    // Out of order on purpose: correlation is by reqId, not arrival.
    replyTo(h, 2, { ok: true, kind: 'string', value: '"B"' })
    replyTo(h, 1, { ok: true, kind: 'string', value: '"A"' })
    await expect(a).resolves.toMatchObject({ value: '"A"' })
    await expect(b).resolves.toMatchObject({ value: '"B"' })
  })

  it('rejects an in-flight command when the terminal closes', async () => {
    const h = makeBridge({ mode: 'repl' })
    const p = h.bridge.evaluate('slow()')
    h.bridge.dispose()
    await expect(p).rejects.toThrow('Terminal closed')
  })

  it('times out a command that never replies, and ignores a late reply', async () => {
    vi.useFakeTimers()
    try {
      const h = makeBridge({ mode: 'repl' })
      const p = h.bridge.evaluate('while(true){}')
      const assertion = expect(p).rejects.toThrow('Evaluation timed out')
      await vi.advanceTimersByTimeAsync(30000)
      await assertion
      expect(() => replyTo(h, 1, { ok: true, value: 'late' })).not.toThrow()
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses to evaluate on a widget bridge', async () => {
    const h = makeBridge()
    await expect(h.bridge.evaluate('1')).rejects.toThrow('mode:"repl"')
  })

  it('refuses to evaluate with no live frame', async () => {
    const bridge = useWidgetBridge({
      iframe: () => null,
      widgetId: () => 'w1',
      files: () => [],
      theme: () => widgetTheme(false),
      mode: () => 'repl',
      onContextMenu: vi.fn(),
      onFocus: vi.fn(),
      onShortcutKey: vi.fn(),
      onLog: vi.fn(),
      onEmbed: vi.fn()
    })
    await expect(bridge.evaluate('1')).rejects.toThrow('Terminal is not running')
  })

  it('tells the sandbox which mode to boot in', async () => {
    const repl = makeBridge({ mode: 'repl' })
    repl.bridge.onMessage(repl.evt({ __nexow: true, type: 'ready' }))
    await vi.waitFor(() =>
      expect(repl.win.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'init', mode: 'repl' }),
        '*'
      )
    )
  })

  it('defaults to widget mode for an ordinary bridge', async () => {
    const h = makeBridge()
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'ready' }))
    await vi.waitFor(() =>
      expect(h.win.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'init', mode: 'widget' }),
        '*'
      )
    )
  })

  it('does not take over the widget registries on ready', async () => {
    const h = makeBridge({ mode: 'repl' })
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'ready' }))
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalled())
    // Registering would route Wire deliveries into the console; clearing would
    // wipe the widget's connection chips just for opening the Logs tab.
    expect(registerBridgeSpy).not.toHaveBeenCalled()
    expect(connClearSpy).not.toHaveBeenCalled()
  })

  it('still claims them for a real widget frame', async () => {
    const h = makeBridge()
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'ready' }))
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalled())
    expect(registerBridgeSpy).toHaveBeenCalledWith('w1', expect.any(Function))
    expect(connClearSpy).toHaveBeenCalledWith('w1')
  })

  // A Terminal frame never registers, so it holds no release fn and cannot take the
  // live widget's routing down with it when the Logs tab closes.
  it('does not deregister the live widget when the terminal closes', async () => {
    const repl = makeBridge({ mode: 'repl' })
    repl.bridge.onMessage(repl.evt({ __nexow: true, type: 'ready' }))
    await vi.waitFor(() => expect(repl.win.postMessage).toHaveBeenCalled())
    repl.bridge.dispose()
    expect(releaseFrameSpy).not.toHaveBeenCalled()
  })

  // ...and a widget frame releases exactly its own registration, leaving any other
  // mounted view of the same widget (the Stats tab's live preview) routable.
  it('releases only its own frame when a widget runtime goes away', async () => {
    const h = makeBridge()
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'ready' }))
    await vi.waitFor(() => expect(registerBridgeSpy).toHaveBeenCalled())
    h.bridge.dispose()
    expect(releaseFrameSpy).toHaveBeenCalledTimes(1)
    expect(unregisterBridgeSpy).not.toHaveBeenCalled()
  })

  it('does not log terminal data calls as widget reads', async () => {
    // This log feeds published data APIs and demo snapshots; an exploratory call
    // typed at a prompt is not part of that contract.
    const h = makeBridge({ mode: 'repl' })
    h.bridge.onMessage(h.evt({
      __nexow: true, type: 'data:request', reqId: 1, method: 'history',
      params: { symbol: 'BTCUSDT', timeframe: '1h', provider: 'binance' }
    }))
    await vi.waitFor(() =>
      expect(h.win.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'data:response', reqId: 1 }), '*'
      )
    )
    expect(dataCallRecordSpy).not.toHaveBeenCalled()
  })
})
