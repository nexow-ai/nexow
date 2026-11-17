// @vitest-environment node
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setSyncSession } from '~/sync/session'
import { setStorageMode } from '~/sync/mode'
import { WidgetJournal } from '~/widgets/mobilePersistence/journal'
import { closeJournalStorage, indexedDbJournalStorage } from '~/widgets/mobilePersistence/indexedDb'
import { readWidgetRuntimeSnapshot } from '~/widgets/mobilePersistence/snapshot'

const { privateGuard } = vi.hoisted(() => ({ privateGuard: vi.fn(async (_id: string) => {}) }))
vi.mock('~/widgets/dataCollab/archiveBinding', () => ({ assertWidgetUsesPrivateData: privateGuard }))

const account = ref<{ sub: string } | null>({ sub: 'owner-a' })
beforeEach(() => {
  privateGuard.mockReset().mockResolvedValue(undefined)
  account.value = { sub: 'owner-a' }
  setSyncSession({} as SupabaseClient, account)
  setStorageMode('cloud')
})
afterEach(async () => {
  vi.restoreAllMocks()
  setStorageMode('local')
  await closeJournalStorage()
})
const createJournal = (id = crypto.randomUUID()) => new WidgetJournal(indexedDbJournalStorage, 'owner-a', id, () => 123)

describe('canonical private widget archive snapshot', () => {
  it('reads accepted local values and excludes deleted keys without waiting for a mounted frame or network', async () => {
    const journal = createJournal()
    await journal.seed({ documents: {
      state: { value: { draft: 'initial' }, deleted: false, revision: 'state-r1' },
      'store:old': { value: 'remove me', deleted: false, revision: 'store-r1' }
    } })
    await journal.stage('state', () => ({ draft: 'latest input', enabled: false, progress: 0 }))
    await journal.stage('store:old', () => null, true)
    await journal.stage('store:task', () => ({ text: 'Keep', done: true }))
    const snapshot = (await readWidgetRuntimeSnapshot(journal.widgetId))!
    expect(snapshot).toEqual({
      state: { draft: 'latest input', enabled: false, progress: 0 },
      items: [{ key: 'task', value: { text: 'Keep', done: true }, updatedAt: 123 }]
    })
    snapshot.state.draft = 'mutated copy'
    expect((await readWidgetRuntimeSnapshot(journal.widgetId))!.state.draft).toBe('latest input')
  })

  it('returns no fallback for a different account, an absent journal or local storage mode', async () => {
    const journal = createJournal()
    await journal.seed({ documents: { state: { value: { secret: 'owner-a' }, deleted: false, revision: null } } })
    expect(await readWidgetRuntimeSnapshot('absent')).toBeNull()
    account.value = { sub: 'owner-b' }
    expect(await readWidgetRuntimeSnapshot(journal.widgetId)).toBeNull()
    account.value = { sub: 'owner-a' }
    setStorageMode('local')
    expect(await readWidgetRuntimeSnapshot(journal.widgetId)).toBeNull()
  })

  it('rejects corrupt journal data instead of silently archiving stale facade values', async () => {
    vi.spyOn(indexedDbJournalStorage, 'read').mockResolvedValueOnce({ schema: 42 } as never)
    await expect(readWidgetRuntimeSnapshot('corrupt')).rejects.toThrow('kept for recovery')
    const journal = createJournal()
    await journal.seed({ documents: { state: { value: [], deleted: false, revision: null } } })
    await expect(readWidgetRuntimeSnapshot(journal.widgetId)).rejects.toThrow('cannot be archived safely')
  })

  it('never reads a stale private journal for an active shared widget', async () => {
    privateGuard.mockRejectedValueOnce(new Error('This widget uses shared session data'))
    const read = vi.spyOn(indexedDbJournalStorage, 'read')
    await expect(readWidgetRuntimeSnapshot('now-shared')).rejects.toThrow('shared session data')
    expect(read).not.toHaveBeenCalled()
  })

  it('rejects a late read across A → B → A before exposing another scope’s data', async () => {
    let finish!: (value: null) => void
    vi.spyOn(indexedDbJournalStorage, 'read').mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const read = readWidgetRuntimeSnapshot('delayed')
    const rejected = expect(read).rejects.toThrow('account or storage mode changed')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    account.value = { sub: 'owner-b' }
    account.value = { sub: 'owner-a' }
    finish(null)
    await rejected
  })
})
