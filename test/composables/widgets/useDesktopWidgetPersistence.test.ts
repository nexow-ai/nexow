import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js'
import { setStorageMode } from '~/sync/mode'
import { canUseWidgetJournalOffline, useDesktopWidgetPersistence } from '~/composables/widgets/useDesktopWidgetPersistence'
import type { MobilePersistencePayload } from '~/widgets/mobilePersistence/client'
import { MobilePersistenceClient } from '~/widgets/mobilePersistence/client'
import type { JournalRecord } from '~/widgets/mobilePersistence/journal'

const owner = ref<string | null>('owner-a')
const readRecord = vi.fn(async (_id: string): Promise<{ widgetId: string } | undefined> => ({ widgetId: 'widget one' }))
const getSession = vi.fn<() => Promise<{ data: { session: Session | null }, error: unknown }>>()
const unsubscribe = vi.fn()
let authEvent!: (event: AuthChangeEvent, session: Session | null) => void
const client = { auth: {
  getSession,
  onAuthStateChange: (callback: typeof authEvent) => {
    authEvent = callback
    return { data: { subscription: { unsubscribe } } }
  }
} }
const fetchPayload = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const collaboration = { active: false }
const outbox = vi.hoisted(() => ({ pending: vi.fn(), flush: vi.fn() }))
vi.mock('~/sync/outbox', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/sync/outbox')>()),
  hasUnacknowledgedWidgetWrites: outbox.pending,
  flushWidgetOutbox: outbox.flush
}))
mockNuxtImport('useAuth', () => () => ({ userId: owner }))
mockNuxtImport('useSupabaseClient', () => () => client)
vi.mock('~/widgets/db', () => ({ getWidgetRecord: (id: string) => readRecord(id) }))
vi.mock('~/sync/collabRouting', () => ({ widgetCollabId: () => collaboration.active ? 'shared-session' : null }))

function session(id = 'owner-a', token = 'verified-access'): Session {
  return { access_token: token, refresh_token: 'refresh', token_type: 'bearer', expires_in: 3600, user: { id } as User }
}
const payload = (): MobilePersistencePayload & { id: string } => ({
  id: 'widget one', persistenceLoaded: true, state: { draft: 'Actual mobile input', enabled: false }, stateRevision: 'state-r1',
  storeItems: [{ widgetId: 'widget one', key: 'task:a', value: { done: false }, updatedAt: 123 }],
  storeRevisions: { 'task:a': 'task-r1', 'deleted-task': 'task-r2' }
})
let scope: EffectScope
const factory = () => scope.run(() => useDesktopWidgetPersistence())!
beforeEach(() => {
  scope = effectScope()
  owner.value = 'owner-a'
  collaboration.active = false
  setStorageMode('cloud')
  readRecord.mockReset().mockResolvedValue({ widgetId: 'widget one' })
  getSession.mockReset().mockResolvedValue({ data: { session: session() }, error: null })
  fetchPayload.mockReset().mockResolvedValue(payload())
  unsubscribe.mockReset()
  outbox.pending.mockReset().mockReturnValue(false)
  outbox.flush.mockReset().mockResolvedValue(true)
  vi.stubGlobal('$fetch', fetchPayload)
})
afterEach(() => {
  scope.stop()
  setStorageMode('local')
  vi.unstubAllGlobals()
})

describe('private desktop widget persistence context', () => {
  it('waits for a new widget head and data to reach the cloud before reading its authoritative baseline', async () => {
    outbox.pending.mockReturnValue(true)
    let finish!: (result: boolean) => void
    outbox.flush.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const context = (await factory().resolve('widget one'))!
    const read = context.readPayload()
    await vi.waitFor(() => expect(outbox.flush).toHaveBeenCalledWith('widget one', 'owner-a'))
    expect(fetchPayload).not.toHaveBeenCalled()
    finish(true)
    await expect(read).resolves.toEqual(payload())
  })

  it('does not fetch a baseline when the first upload failed or the account changed during it', async () => {
    outbox.pending.mockReturnValue(true)
    const desktop = factory()
    const context = (await desktop.resolve('widget one'))!
    outbox.flush.mockResolvedValueOnce(false)
    await expect(context.readPayload()).rejects.toThrow('finish saving')
    expect(fetchPayload).not.toHaveBeenCalled()
    let finish!: (result: boolean) => void
    outbox.flush.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const read = context.readPayload()
    const rejected = expect(read).rejects.toThrow('account or storage mode changed')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    owner.value = 'owner-b'
    owner.value = 'owner-a'
    finish(true)
    await rejected
    expect(fetchPayload).not.toHaveBeenCalled()
  })

  it('permits offline journal recovery only for temporary transport or server failures', () => {
    for (const error of [new TypeError('Failed to fetch'), { name: 'AuthRetryableFetchError' }, { name: 'FetchError' }, { statusCode: 503 }]) {
      expect(canUseWidgetJournalOffline(error)).toBe(true)
    }
    for (const error of [new Error('Malformed successful response'), { statusCode: 401 }, { status: 403 }, { statusCode: 404 }, null]) {
      expect(canUseWidgetJournalOffline(error)).toBe(false)
    }
  })

  it('reads the authoritative owner-scoped payload instead of treating the workspace cache as a data baseline', async () => {
    const context = await factory().resolve('widget one')
    expect(context?.ownerId).toBe('owner-a')
    expect(context?.token()).toBe('verified-access')
    expect(fetchPayload).not.toHaveBeenCalled()
    await expect(context!.readPayload()).resolves.toEqual(payload())
    expect(fetchPayload).toHaveBeenCalledWith('/api/mobile/widgets/widget%20one/embed', { headers: { authorization: 'Bearer verified-access' } })
  })

  it('never asks the server for a preview running under a synthetic id', async () => {
    expect(await factory().resolve('community:post-1')).toBeNull()
    expect(fetchPayload).not.toHaveBeenCalled()
  })

  it('does not create a private context for local mode, signed-out viewers, absent records or shared projections', async () => {
    const desktop = factory()
    setStorageMode('local')
    expect(await desktop.resolve('widget one')).toBeNull()
    setStorageMode('cloud')
    owner.value = null
    expect(await desktop.resolve('widget one')).toBeNull()
    owner.value = 'owner-a'
    collaboration.active = true
    expect(await desktop.resolve('widget one')).toBeNull()
    collaboration.active = false
    readRecord.mockResolvedValue(undefined)
    expect(await desktop.resolve('widget one')).toBeNull()
    expect(getSession).not.toHaveBeenCalled()
  })

  it('rejects a session for another account and a definitive signed-out session', async () => {
    const desktop = factory()
    getSession.mockResolvedValueOnce({ data: { session: session('owner-b') }, error: null })
    await expect(desktop.resolve('widget one')).rejects.toThrow('widget’s account')
    getSession.mockResolvedValueOnce({ data: { session: null }, error: null })
    await expect(desktop.resolve('widget one')).rejects.toThrow('widget’s account')
    expect(fetchPayload).not.toHaveBeenCalled()
  })

  it('allows a tokenless context on a network failure so only a previously trusted journal can be opened offline', async () => {
    getSession.mockRejectedValue(new TypeError('Failed to fetch'))
    const context = await factory().resolve('widget one')
    expect(context?.ownerId).toBe('owner-a')
    expect(context?.token()).toBeNull()
    expect(context).not.toHaveProperty('payload')
    await expect(context!.readPayload()).rejects.toThrow('Failed to fetch')
    expect(fetchPayload).not.toHaveBeenCalled()
    getSession.mockResolvedValue({ data: { session: session('owner-a', 'reconnected') }, error: null })
    await expect(context!.readPayload()).resolves.toEqual(payload())
    expect(context?.token()).toBe('reconnected')
  })

  it('does not treat definitive auth errors as offline authorization', async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: new Error('Session revoked') })
    await expect(factory().resolve('widget one')).rejects.toThrow('Session revoked')
  })

  it.each(['signed-out', 'wrong-owner', 'returned-error', 'thrown-error'] as const)(
    'withdraws an existing journal context after a definitive %s session read even while the auth ref remains stale', async (failure) => {
      const context = (await factory().resolve('widget one'))!
      if (failure === 'thrown-error') getSession.mockRejectedValueOnce(new Error('Session revoked'))
      else getSession.mockResolvedValueOnce({
        data: { session: failure === 'wrong-owner' ? session('owner-b') : null },
        error: failure === 'returned-error' ? new Error('Session revoked') : null
      })
      await expect(context.readPayload()).rejects.toThrow()
      // The bridge may retain an authoritative journal, but it cannot authorize
      // that cached data after getSession definitively rejected this identity.
      expect(owner.value).toBe('owner-a')
      expect(context.token()).toBeNull()
      expect(() => context.assertCurrent()).toThrow('account or storage mode changed')
      expect(fetchPayload).not.toHaveBeenCalled()
    }
  )

  it('discards a delayed record lookup after an A → B → A transition', async () => {
    let finish!: (record: { widgetId: string }) => void
    readRecord.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const context = factory().resolve('widget one')
    owner.value = 'owner-b'
    owner.value = 'owner-a'
    finish({ widgetId: 'widget one' })
    await expect(context).rejects.toThrow('account or storage mode changed')
    expect(getSession).not.toHaveBeenCalled()
  })

  it('rejects a late authoritative response after an account or storage transition', async () => {
    const context = (await factory().resolve('widget one'))!
    let finish!: (data: unknown) => void
    fetchPayload.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const read = context.readPayload()
    const rejected = expect(read).rejects.toThrow('account or storage mode changed')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    owner.value = 'owner-b'
    owner.value = 'owner-a'
    finish(payload())
    await rejected
    expect(context.token()).toBeNull()
    expect(() => context.assertCurrent()).toThrow('account or storage mode changed')
  })

  it('rejects storage-mode A → B → A even when the final owner is unchanged', async () => {
    const context = (await factory().resolve('widget one'))!
    setStorageMode('local')
    setStorageMode('cloud')
    expect(context.token()).toBeNull()
    expect(() => context.assertCurrent()).toThrow('account or storage mode changed')
  })

  it('accepts refreshed tokens only for the current owner and withdraws disposed contexts', async () => {
    const context = (await factory().resolve('widget one'))!
    authEvent('TOKEN_REFRESHED', session('owner-a', 'fresh-token'))
    expect(context.token()).toBe('fresh-token')
    authEvent('SIGNED_IN', session('owner-b', 'other-account-token'))
    expect(context.token()).toBeNull()
    authEvent('SIGNED_IN', session('owner-a', 'returned-token'))
    expect(context.token()).toBeNull()
    scope.stop()
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(() => context.assertCurrent()).toThrow('account or storage mode changed')
  })

  it('keeps explicitly managed contexts valid until the final local checkpoint has drained', async () => {
    const desktop = scope.run(() => useDesktopWidgetPersistence({ autoDispose: false }))!
    const context = (await desktop.resolve('widget one'))!
    scope.stop()
    expect(() => context.assertCurrent()).not.toThrow()
    expect(context.token()).toBe('verified-access')
    expect(unsubscribe).not.toHaveBeenCalled()
    desktop.dispose()
    expect(() => context.assertCurrent()).toThrow('account or storage mode changed')
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('still rejects A → B → A during a final local commit after its component scope has stopped', async () => {
    const desktop = scope.run(() => useDesktopWidgetPersistence({ autoDispose: false }))!
    const context = (await desktop.resolve('widget one'))!
    let stored: JournalRecord | null = null
    let finish!: () => void
    let delayCommit = false
    const runtime = new MobilePersistenceClient({
      ownerId: context.ownerId, widgetId: 'widget one', native: false,
      token: () => null, assertCurrent: context.assertCurrent,
      storage: {
        async read() { return stored ? structuredClone(stored) : null },
        async compareAndSet(_owner, _widget, expected, next) {
          if (delayCommit) await new Promise<void>(resolve => { finish = resolve })
          if ((stored?.sequence ?? null) !== expected) return false
          stored = structuredClone(next)
          return true
        }
      }
    })
    try {
      await runtime.prepare(payload())
      delayCommit = true
      const finalCommit = runtime.stageState({ draft: 'last input' })
      const rejected = expect(finalCommit).rejects.toThrow('account or storage mode changed')
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      scope.stop()
      owner.value = 'owner-b'
      owner.value = 'owner-a'
      finish()
      await rejected
      expect(context.token()).toBeNull()
      expect(() => context.assertCurrent()).toThrow('account or storage mode changed')
    } finally { runtime.dispose(); desktop.dispose() }
  })

  it.each([
    { persistenceLoaded: false }, { state: null }, { stateRevision: undefined },
    { storeRevisions: {} }, { storeItems: null }, { id: 'another-widget' },
    { storeRevisions: { 'task:a': '' } }
  ])('rejects incomplete snapshots without replacing them with empty defaults: %j', async (invalid) => {
    fetchPayload.mockResolvedValueOnce({ ...payload(), ...invalid })
    const context = (await factory().resolve('widget one'))!
    await expect(context.readPayload()).rejects.toThrow()
  })

  it('propagates an authoritative read failure without a fabricated empty result', async () => {
    fetchPayload.mockRejectedValueOnce(new Error('Backend unavailable'))
    const context = (await factory().resolve('widget one'))!
    await expect(context.readPayload()).rejects.toThrow('Backend unavailable')
  })
})
