import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type Ref, type EffectScope } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { ENTRY_PATH } from '~/widgets/files'
import { useWidgetDataRuntime } from '~/composables/collab/useWidgetDataRuntime'

const mocks = vi.hoisted(() => ({ states: new Map<string, unknown>(), rpc: vi.fn(), channel: vi.fn(), fetcher: vi.fn() }))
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
  mocks.states.clear(); mocks.rpc.mockReset(); mocks.channel.mockReset(); mocks.fetcher.mockReset()
  info = { id, title: 'Tasks', ownerId: 'alice', widgetId: 'original', source: { code, files: [{ path: ENTRY_PATH, code }] }, items: [item(1)], members: [] }
  mocks.fetcher.mockImplementation(async (_url: string, opts: { body: { method: string; updates?: unknown } }) => ({ result: opts.body.method === 'info' ? info : opts.body.method === 'accessible' ? true : [] }))
  vi.stubGlobal('$fetch', mocks.fetcher)
  token = ref(jwt('alice')); scope = effectScope()
  runtime = scope.run(() => useWidgetDataRuntime(() => widgetId, () => [{ path: ENTRY_PATH, code }], { session: () => ({ id, viewerId: 'alice' }), token: () => token.value }))!
  runtime.beginFrame()
})
afterEach(() => { runtime.dispose(); scope.stop(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('native shared runtime with no browser session', () => {
  it('reads and writes through the authenticated shared transport, never personal IndexedDB or anonymous RPC', async () => {
    expect(await runtime.state()).toEqual({ filter: 'all' })
    await runtime.writeState({ filter: 'today' })
    expect(mocks.fetcher.mock.calls.at(-1)![1]).toMatchObject({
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
    mocks.fetcher.mockRejectedValueOnce({ statusCode: 409, data: { statusMessage: 'data_conflict', data: { code: '40001' } } })
    await expect(runtime.writeState({ filter: 'mine' })).rejects.toThrow('data_conflict')
    expect(mocks.fetcher.mock.calls.at(-1)![1].body.updates[0].expectedRev).toBe(1)
    expect(runtime.notices.value[widgetId]).toBe('conflict')
  })
  it('rejects a late reply across A to B to A and retains the shared storage destination', async () => {
    let resolve!: (result: unknown) => void
    mocks.fetcher.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    const pending = runtime.state()
    token.value = jwt('bob'); token.value = jwt('alice')
    resolve({ result: info })
    await expect(pending).rejects.toThrow('access_revoked')
    expect(runtime.usesSharedFrame()).toBe(true)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
  it('rotates the same viewer token in place and stops all access after revocation', async () => {
    await runtime.state(); token.value = jwt('alice', 'refreshed')
    await runtime.store('put', 'todo', { done: true })
    expect(mocks.fetcher.mock.calls.at(-1)![1].headers.authorization).toBe('Bearer ' + token.value)
    mocks.fetcher.mockRejectedValueOnce({ statusCode: 403 })
    await expect(runtime.store('list', '')).rejects.toThrow('access_revoked')
    expect(runtime.notices.value[widgetId]).toBe('revoked')
    const calls = mocks.fetcher.mock.calls.length
    await expect(runtime.store('put', 'todo', { done: false })).rejects.toThrow('access_revoked')
    expect(mocks.fetcher).toHaveBeenCalledTimes(calls)
  })
})
