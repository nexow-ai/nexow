import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type Ref, type EffectScope } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { ENTRY_PATH } from '~/widgets/files'
import { useWidgetDataRuntime } from '~/composables/collab/useWidgetDataRuntime'
import type { DataItem, DataSessionInfo, DataUpdate } from '~/widgets/dataCollab/contracts'
import type { SharedJournalRecord } from '~/widgets/dataCollab/durableJournal'

const mocks = vi.hoisted(() => ({ states: new Map<string, unknown>(), journals: new Map<string, unknown>(), rpc: vi.fn(), channel: vi.fn(), fetcher: vi.fn(), loader: vi.fn() }))
vi.mock('~/widgets/loadPersistence', () => ({ loadSharedWidgetPersistence: mocks.loader }))
vi.mock('~/widgets/dataCollab/durableStorage', () => ({ sharedJournalStorage: () => ({
  read: async (owner: string, scope: string) => structuredClone(mocks.journals.get(owner + ':' + scope) ?? null),
  compareAndSet: async (owner: string, scope: string, sequence: number | null, record: SharedJournalRecord) => {
    const current = mocks.journals.get(owner + ':' + scope) as SharedJournalRecord | undefined
    if ((current?.sequence ?? null) !== sequence) return false
    mocks.journals.set(owner + ':' + scope, structuredClone(record)); return true
  }
}) }))
mockNuxtImport('useSupabaseClient', () => () => ({ rpc: mocks.rpc, channel: mocks.channel, removeChannel: vi.fn() }))
mockNuxtImport('useAuth', () => () => ({ userId: ref(null) }))
mockNuxtImport('useWidgetDataCollaboration', () => () => ({ bindings: ref({}) }))
mockNuxtImport('useState', () => (key: string, init: () => unknown) => {
  if (!mocks.states.has(key)) mocks.states.set(key, ref(init()))
  return mocks.states.get(key)
})
const id = '10000000-0000-4000-8000-000000000001', widgetId = 'shared-data:' + id
const code = 'export function render(){}'
const jwt = (sub: string, nonce = '') => 'header.' + btoa(JSON.stringify({ sub, nonce })) + '.signature'
const item = (rev: number, by = 'alice') => ({ session_id: id, kind: 'state', key: 'filter', value: 'all', rev, deleted: false, updated_at: '2026-11-15T12:00:00Z', updated_by: by })
let scope: EffectScope, token: Ref<string>, info: Record<string, unknown>
let runtime: ReturnType<typeof useWidgetDataRuntime>
beforeEach(() => {
  mocks.loader.mockReset().mockImplementation(() => import('~/widgets/dataCollab/durableRuntime'))
  mocks.states.clear(); mocks.journals.clear(); mocks.rpc.mockReset(); mocks.channel.mockReset(); mocks.fetcher.mockReset()
  info = { id, title: 'Tasks', ownerId: 'alice', widgetId: 'original', source: { code, files: [{ path: ENTRY_PATH, code }] }, items: [item(1)], members: [] }
  mocks.fetcher.mockImplementation(async (_url: string, opts: { body: { method: string; updates?: DataUpdate[] } }) => {
    if (opts.body.method === 'info') return { result: structuredClone(info) }
    if (opts.body.method === 'accessible') return { result: true }
    const rows = opts.body.updates!.map(update => ({ session_id: id, kind: update.kind, key: update.key, value: update.value ?? null,
      rev: update.expectedRev + 1, deleted: !!update.deleted, updated_at: '2026-11-15T12:00:01Z', updated_by: 'alice' }))
    const byId = new Map((info.items as DataItem[]).map(item => [item.kind + ':' + item.key, item]))
    for (const item of rows) byId.set(item.kind + ':' + item.key, item)
    info = { ...info, items: [...byId.values()] }
    return { result: rows }
  })
  vi.stubGlobal('$fetch', mocks.fetcher)
  token = ref(jwt('alice')); scope = effectScope()
  runtime = scope.run(() => useWidgetDataRuntime(() => widgetId, () => [{ path: ENTRY_PATH, code }], { session: () => ({ id, viewerId: 'alice' }), token: () => token.value }))!
  runtime.beginFrame()
})
afterEach(async () => { await runtime.dispose(); scope.stop(); delete window.nexowPersistence; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('native shared runtime with no browser session', () => {
  it('waits for the shared persistence module before reading or acknowledging durable storage', async () => {
    let finish!: (module: typeof import('~/widgets/dataCollab/durableRuntime')) => void
    mocks.loader.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const state = runtime.state()
    let checkpointDone = false
    const checkpoint = runtime.checkpoint().then(result => { checkpointDone = true; return result })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    expect(checkpointDone).toBe(false)
    expect(mocks.fetcher).not.toHaveBeenCalled()
    expect(mocks.journals.size).toBe(0)
    expect(runtime.persistenceStatus().status).toBe('pending')
    finish(await import('~/widgets/dataCollab/durableRuntime'))
    expect(await state).toEqual({ filter: 'all' })
    expect(await checkpoint).toMatchObject({ durable: true, status: 'saved' })
    await runtime.writeState({ filter: 'after hydration' })
    await runtime.checkpoint()
    // A checkpoint promises the local journal, while remote synchronization may
    // still be pending. Assert the accepted value at that durability boundary.
    const stored = [...mocks.journals.values()][0] as SharedJournalRecord
    expect(stored.items.find(row => row.key === 'filter')?.value).toBe('after hydration')
  })

  it('rejects a delayed shared module across owner A → B → A without seeding a journal', async () => {
    let finish!: (module: typeof import('~/widgets/dataCollab/durableRuntime')) => void
    mocks.loader.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const rejected = expect(runtime.state()).rejects.toThrow('access_revoked')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    token.value = jwt('bob'); token.value = jwt('alice', 'refreshed')
    finish(await import('~/widgets/dataCollab/durableRuntime'))
    await rejected
    expect(mocks.fetcher).not.toHaveBeenCalled()
    expect(mocks.journals.size).toBe(0)
  })

  it('rejects source changes while the shared module loads before any storage or RPC access', async () => {
    await runtime.dispose()
    const source = ref(code)
    runtime = scope.run(() => useWidgetDataRuntime(() => widgetId, () => [{ path: ENTRY_PATH, code: source.value }], {
      session: () => ({ id, viewerId: 'alice' }), token: () => token.value
    }))!
    runtime.beginFrame()
    let finish!: (module: typeof import('~/widgets/dataCollab/durableRuntime')) => void
    mocks.loader.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const rejected = expect(runtime.state()).rejects.toThrow('code_changed')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    source.value = 'export function render(){ return "changed" }'
    finish(await import('~/widgets/dataCollab/durableRuntime'))
    await rejected
    expect(runtime.notices.value[widgetId]).toBe('code_changed')
    expect(mocks.fetcher).not.toHaveBeenCalled()
    expect(mocks.journals.size).toBe(0)
  })

  it('retries an unavailable shared module without accepting empty defaults', async () => {
    mocks.loader.mockRejectedValueOnce(new Error('Shared chunk unavailable'))
    await expect(runtime.state()).rejects.toThrow('Shared chunk unavailable')
    expect(mocks.journals.size).toBe(0)
    expect(mocks.fetcher).not.toHaveBeenCalled()
    expect(await runtime.state()).toEqual({ filter: 'all' })
    expect(mocks.loader).toHaveBeenCalledTimes(2)
    expect(await runtime.checkpoint()).toMatchObject({ durable: true, status: 'saved' })
  })

  it('boots and durably accepts shared edits offline with a trusted native owner/snapshot and no bearer', async () => {
    runtime.dispose()
    token.value = ''
    const port: NonNullable<Window['nexowPersistence']> = { onmessage: null, postMessage(raw) {
      const request = JSON.parse(raw) as { requestId: string }
      queueMicrotask(() => port.onmessage?.({ data: JSON.stringify({ requestId: request.requestId, result: { durable: true, status: 'pending' } }) }))
    } }
    window.nexowPersistence = port
    runtime = scope.run(() => useWidgetDataRuntime(() => widgetId, () => [{ path: ENTRY_PATH, code }], {
      session: () => ({ id, viewerId: 'alice' }), token: () => null, ownerId: () => 'alice', snapshot: () => info as unknown as DataSessionInfo
    }))!
    runtime.beginFrame()
    expect(await runtime.state()).toEqual({ filter: 'all' })
    await runtime.writeState({ filter: 'offline work' })
    expect(await runtime.checkpoint()).toMatchObject({ durable: true, status: 'pending' })
    const record = [...mocks.journals.values()][0] as SharedJournalRecord
    expect(record.widgetId).toBe('shared-data:' + id)
    expect(record.items.find(item => item.key === 'filter')?.value).toBe('offline work')
    expect(mocks.fetcher).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('does not accept arbitrary owner/snapshot props without the trusted native port or a bearer', async () => {
    runtime.dispose(); token.value = ''
    runtime = scope.run(() => useWidgetDataRuntime(() => widgetId, () => [{ path: ENTRY_PATH, code }], {
      session: () => ({ id, viewerId: 'alice' }), token: () => null, ownerId: () => 'alice', snapshot: () => info as unknown as DataSessionInfo
    }))!
    runtime.beginFrame()
    await expect(runtime.state()).rejects.toThrow('access_revoked')
    expect(mocks.journals.size).toBe(0)
  })
  it('reads and writes through the authenticated shared transport, never personal IndexedDB or anonymous RPC', async () => {
    expect(await runtime.state()).toEqual({ filter: 'all' })
    await runtime.writeState({ filter: 'today' })
    // SDK acceptance now follows the durable local write. drain additionally
    // waits for the original shared RPC batch to reach the server.
    await runtime.drain()
    expect(mocks.fetcher.mock.calls.findLast(call => call[1].body.method === 'write')![1]).toMatchObject({
      headers: { authorization: 'Bearer ' + jwt('alice') },
      body: { method: 'write', updates: [{ kind: 'state', key: 'filter', value: 'today', deleted: false, expectedRev: 1 }] }
    })
    expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.channel).not.toHaveBeenCalled()
  })
  it('signals remote updates without advancing the revision observed by the running widget', async () => {
    vi.useFakeTimers(); vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    await runtime.state()
    info = { ...info, items: [item(2, 'bob')] }
    await vi.advanceTimersByTimeAsync(10000)
    expect(runtime.notices.value[widgetId]).toBe('updates')
    await runtime.writeState({ filter: 'mine' })
    await expect(runtime.drain()).rejects.toThrow(/review/)
    const record = [...mocks.journals.values()][0] as SharedJournalRecord
    expect(record.pending[0]!.updates[0]!.expectedRev).toBe(1)
    expect(record.items.find(item => item.key === 'filter')?.value).toBe('mine')
    expect(runtime.notices.value[widgetId]).toBe('conflict')
  })
  it('rejects a late reply across A to B to A and retains the shared storage destination', async () => {
    let resolve!: (result: unknown) => void
    let started!: () => void
    const requested = new Promise<void>(r => { started = r })
    mocks.fetcher.mockImplementationOnce(() => { started(); return new Promise(r => { resolve = r }) })
    const pending = runtime.state()
    // Local journal initialization now precedes the RPC. Wait for the actual
    // in-flight request and attach rejection handling before switching account.
    const rejected = expect(pending).rejects.toThrow('access_revoked')
    await requested
    token.value = jwt('bob'); token.value = jwt('alice')
    resolve({ result: info })
    await rejected
    expect(runtime.usesSharedFrame()).toBe(true)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
  it('rotates the same viewer token in place and stops all access after revocation', async () => {
    await runtime.state(); token.value = jwt('alice', 'refreshed')
    await runtime.store('put', 'todo', { done: true })
    await runtime.drain()
    expect(mocks.fetcher.mock.calls.findLast(call => call[1].body.method === 'write')![1].headers.authorization).toBe('Bearer ' + token.value)
    mocks.fetcher.mockRejectedValueOnce({ statusCode: 403 })
    await expect(runtime.drain()).rejects.toThrow('access_revoked')
    expect(runtime.notices.value[widgetId]).toBe('revoked')
    const calls = mocks.fetcher.mock.calls.length
    await expect(runtime.store('put', 'todo', { done: false })).rejects.toThrow('access_revoked')
    expect(mocks.fetcher).toHaveBeenCalledTimes(calls)
  })

  it('retries retained shared changes only after fresh same-viewer authorization succeeds', async () => {
    await runtime.state(); await runtime.drain()
    const authorizedFetch = mocks.fetcher.getMockImplementation()!
    let authorized = false
    mocks.fetcher.mockImplementation((...args: unknown[]) => authorized ? authorizedFetch(...args) : Promise.reject({ statusCode: 403 }))
    // Permission may be reported just after local acceptance; the queued edit is
    // kept either way, and cannot be sent until the host explicitly retries.
    await runtime.writeState({ filter: 'retained work' }).catch(() => {})
    await new Promise(resolve => setTimeout(resolve, 0))
    const record = [...mocks.journals.values()][0] as SharedJournalRecord
    expect(record.pending[0]!.updates[0]).toMatchObject({ key: 'filter', value: 'retained work', expectedRev: 1 })
    expect(runtime.notices.value[widgetId]).toBe('revoked')
    token.value = jwt('bob')
    await expect(runtime.retryPersistence()).rejects.toThrow('access_revoked')
    authorized = true; token.value = jwt('alice', 'new-session')
    await runtime.retryPersistence()
    expect(await runtime.checkpoint()).toMatchObject({ durable: true, status: 'saved' })
    expect((info.items as DataItem[]).find(item => item.key === 'filter')?.value).toBe('retained work')
    expect(mocks.fetcher.mock.calls.filter(call => call[1].body.method === 'write')).toHaveLength(1)
  })
})
