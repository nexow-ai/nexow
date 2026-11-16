// @vitest-environment node
import 'fake-indexeddb/auto'
import { openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setSyncSession } from '~/sync/session'
import { setStorageMode } from '~/sync/mode'
import { WidgetJournal } from '~/widgets/mobilePersistence/journal'
import { indexedDbJournalStorage, beginOwnerJournalMigration, closeJournalStorage, listOwnerJournals } from '~/widgets/mobilePersistence/indexedDb'
import { beginWidgetPersistenceMove, type WidgetPersistenceMove } from '~/widgets/mobilePersistence/migration'
import { assertWidgetDataAcceptance, registerWidgetDataFlush } from '~/widgets/dataCollab/persistence'

const account = ref<{ sub: string } | null>(null)
const session = vi.fn(), rpc = vi.fn()
const client = { auth: { getSession: session }, rpc }
const moves: WidgetPersistenceMove[] = []
const leases: Awaited<ReturnType<typeof beginOwnerJournalMigration>>[] = []
const local = new Map<string, string>()
const revision = '2026-11-16T12:00:00.000001Z'
const request = vi.fn(async (_path: string, options: { body: Record<string, unknown> }) => ({ operationId: options.body.operationId as string, revision }))
beforeEach(() => {
  account.value = { sub: crypto.randomUUID() }
  setSyncSession(client as unknown as SupabaseClient, account)
  setStorageMode('cloud')
  session.mockReset().mockResolvedValue({ data: { session: { user: { id: account.value.sub }, access_token: 'verified-owner' } }, error: null })
  rpc.mockReset().mockResolvedValue({ data: [], error: null })
  request.mockClear()
  local.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => { local.set(key, value) },
    removeItem: (key: string) => { local.delete(key) }
  })
})
afterEach(async () => {
  for (const move of moves.splice(0)) await move.release()
  for (const lease of leases.splice(0)) await lease.release()
  await closeJournalStorage()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setStorageMode('local')
})
async function journal(owner = account.value!.sub, widget = crypto.randomUUID()) {
  const result = new WidgetJournal(indexedDbJournalStorage, owner, widget)
  await result.seed({ documents: { state: { value: { input: 'baseline', enabled: false }, deleted: false, revision: null } } })
  return result
}
async function move() {
  const result = await beginWidgetPersistenceMove({ request })
  moves.push(result)
  return result
}

describe('private widget storage moves', () => {
  it('syncs accepted state and tasks from closed widgets, seals them, and leaves foreign pending data untouched', async () => {
    const own = await journal(), foreign = await journal(crypto.randomUUID())
    await own.stage('state', () => ({ input: 'last accepted offline edit', enabled: false, progress: 0 }))
    await own.stage('store:task', () => ({ text: 'Keep', done: true }))
    await foreign.stage('state', () => ({ input: 'other account draft' }))
    const moving = await move()
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining([
      `/api/mobile/widgets/${own.widgetId}/state`, `/api/mobile/widgets/${own.widgetId}/store`
    ]))
    expect((await own.read())!.documents.state!.value).toEqual({ input: 'last accepted offline edit', enabled: false, progress: 0 })
    expect((await listOwnerJournals(own.ownerId))[0]!.documents.state!.pending).toEqual([])
    expect((await foreign.read())!.documents.state!.pending).toHaveLength(1)
    await expect(own.stage('state', () => ({ input: 'unaccepted during move' }))).rejects.toThrow('moving')
    expect(() => assertWidgetDataAcceptance(own.ownerId)).toThrow('moving')
    expect(() => assertWidgetDataAcceptance(foreign.ownerId)).not.toThrow()
    await foreign.stage('store:another', () => 'foreign account remains writable')
    moving.setMode('local')
    await moving.assertSealed()
    await moving.release()
    expect(() => assertWidgetDataAcceptance(own.ownerId)).not.toThrow()
    expect((await own.read())!.documents.state!.value).toMatchObject({ input: 'last accepted offline edit' })
  })

  it('waits for every mounted frame barrier before sealing unmounted journals', async () => {
    const saved = await journal()
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    const flush = vi.fn(() => gate)
    const unregister = registerWidgetDataFlush(saved.widgetId, flush)
    try {
      let completed = false
      const preparing = move().then(result => { completed = true; return result })
      await vi.waitFor(() => expect(flush).toHaveBeenCalledOnce())
      expect(completed).toBe(false)
      finish()
      await preparing
      expect(completed).toBe(true)
    } finally { unregister() }
  })

  it('aborts unresolved cloud writes without clearing the accepted local values or leaving a gate behind', async () => {
    const saved = await journal()
    await saved.stage('state', () => ({ input: 'saved offline' }))
    const offline = vi.fn(async () => { throw new Error('offline') })
    await expect(beginWidgetPersistenceMove({ request: offline })).rejects.toThrow()
    expect((await saved.read())!.documents.state!.value).toEqual({ input: 'saved offline' })
    expect((await saved.read())!.documents.state!.pending).toHaveLength(1)
    expect(() => assertWidgetDataAcceptance(saved.ownerId)).not.toThrow()
    await saved.stage('store:retry', () => 'still writable after failed move')
  })

  it('keeps conflicts and legacy local-mode pending journals for explicit recovery', async () => {
    const saved = await journal()
    await saved.stage('state', () => ({ input: 'local version' }))
    const attempted = await saved.claim('state', 'view')
    await saved.fail('state', attempted!.id, undefined, { value: { input: 'remote version' }, deleted: false, revision })
    await expect(move()).rejects.toThrow()
    expect((await saved.read())!.documents.state!.conflict!.value).toEqual({ input: 'remote version' })
    expect(request).not.toHaveBeenCalled()
    await saved.resolveConflicts('local')
    setStorageMode('local')
    await expect(move()).rejects.toThrow('Resolve the saved changes')
    expect((await saved.read())!.documents.state!.pending).toHaveLength(1)
  })

  it('refuses shared widget sessions instead of copying their data as private', async () => {
    const saved = await journal()
    rpc.mockResolvedValueOnce({ data: [{ id: 'session', status: 'owner', widgetId: saved.widgetId }], error: null })
    await expect(move()).rejects.toThrow('End or leave shared widget data sessions')
    expect(request).not.toHaveBeenCalled()
    expect(() => assertWidgetDataAcceptance(saved.ownerId)).not.toThrow()
    await saved.stage('store:kept', () => true)
  })

  it('rejects owner and storage A → B → A while a move is preparing or sealed', async () => {
    let finish!: (value: unknown) => void
    session.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const owner = account.value!.sub
    const preparing = beginWidgetPersistenceMove()
    const rejected = expect(preparing).rejects.toThrow('account or storage mode changed')
    account.value = { sub: 'other-account' }
    account.value = { sub: owner }
    finish({ data: { session: { user: { id: owner }, access_token: 'owner' } }, error: null })
    await rejected
    const moving = await move()
    setStorageMode('local')
    setStorageMode('cloud')
    expect(() => moving.assertCurrent()).toThrow('account or storage mode changed')
  })

  it('rejects corrupt owner journals while leaving foreign records and the corrupt bytes intact', async () => {
    const saved = await journal(), foreign = await journal(crypto.randomUUID())
    const database = await openDB('nexow-widget-journal', 1)
    await database.put('widgets', { schema: 42 }, JSON.stringify([saved.ownerId, saved.widgetId]))
    database.close()
    await expect(move()).rejects.toThrow('kept for recovery')
    await expect(saved.read()).rejects.toThrow('kept for recovery')
    expect((await foreign.read())!.ownerId).toBe(foreign.ownerId)
    expect(() => assertWidgetDataAcceptance(saved.ownerId)).not.toThrow()
  })

  it('atomically rejects a changed sequence set and all writes after seal, with crash-expiry recovery', async () => {
    const saved = await journal()
    const lease = await beginOwnerJournalMigration(saved.ownerId)
    leases.push(lease)
    const privileged = new WidgetJournal(lease.storage, saved.ownerId, saved.widgetId)
    const before = await listOwnerJournals(saved.ownerId)
    await privileged.stage('state', () => ({ input: 'accepted before seal' }))
    await expect(lease.seal(before)).rejects.toThrow('changed during')
    await lease.seal(await listOwnerJournals(saved.ownerId))
    await expect(privileged.stage('state', () => ({ input: 'after seal' }))).rejects.toThrow('moving')
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 120_001)
    await saved.stage('store:after-crash', () => 'expired gate does not strand the owner')
    expect((await saved.read())!.documents['store:after-crash']!.value).toBe('expired gate does not strand the owner')
  })
})
