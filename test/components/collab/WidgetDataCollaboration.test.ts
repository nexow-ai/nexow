import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, onBeforeUnmount, ref } from 'vue'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetDataHost from '~/components/collab/WidgetDataHost.vue'
import WidgetDataInbox from '~/components/collab/WidgetDataInbox.vue'
import WidgetDataNotice from '~/components/collab/WidgetDataNotice.vue'
import { useWidgetDataCollaboration } from '~/composables/collab/useWidgetDataCollaboration'
import { useWidgetDataRuntime, useWidgetDataNotices } from '~/composables/collab/useWidgetDataRuntime'
import type { DataItem, DataSession, DataSessionInfo, DataUpdate } from '~/widgets/dataCollab/contracts'
import { registerWidgetDataFlush } from '~/widgets/dataCollab/persistence'
import { setStorageMode, storageMode } from '~/sync/mode'
import { useSettings } from '~/composables/settings/useSettings'
import { setSyncSession } from '~/sync/session'
import type { SupabaseClient } from '@supabase/supabase-js'
import { __resetOutbox } from '~/sync/outbox'
import { SHARED_JOURNAL_LEASE_MS, type SharedJournalRecord } from '~/widgets/dataCollab/durableJournal'

enableAutoUnmount(afterEach)
const { rpc, fetcher, rerender, savedState, savedItem, deletedItem, record, createRecord, applyRows, flushWidget } = vi.hoisted(() => ({
  rpc: vi.fn(), fetcher: vi.fn(), rerender: vi.fn(), savedState: vi.fn(), savedItem: vi.fn(), deletedItem: vi.fn(), record: vi.fn(), createRecord: vi.fn(), applyRows: vi.fn(), flushWidget: vi.fn()
}))
const { journals } = vi.hoisted(() => ({ journals: new Map<string, SharedJournalRecord>() }))
// Each UI scenario starts with its own durable store. Journal/IndexedDB storage
// has separate integration coverage; transport and lifecycle behavior stay real.
vi.mock('~/widgets/dataCollab/durableStorage', () => ({ sharedJournalStorage: () => ({
  read: async (owner: string, scope: string) => structuredClone(journals.get(owner + ':' + scope) ?? null),
  compareAndSet: async (owner: string, scope: string, sequence: number | null, next: SharedJournalRecord) => {
    const key = owner + ':' + scope
    if ((journals.get(key)?.sequence ?? null) !== sequence) return false
    journals.set(key, structuredClone(next)); return true
  }
}) }))
const auth = { userId: ref<string | null>('owner') }
const syncUser = ref<{ sub: string } | null>({ sub: 'owner' })
const friends = { friends: ref([{ id: 'friend', display_name: 'Ada', username: 'ada' }]), ensureFriendsLoaded: vi.fn(async () => {}) }
const callbacks: { table: string; callback: (payload: { new: Record<string, unknown> }) => void }[] = []
const emptyQuery = { select: () => emptyQuery, eq: () => emptyQuery, in: () => emptyQuery, order: () => emptyQuery, limit: () => emptyQuery, upsert: async () => ({ data: [], error: null }), then: (resolve: (value: unknown) => void) => resolve({ data: [], error: null }) }
const client = {
  rpc,
  from: () => emptyQuery,
  channel: () => {
    const channel = {
      on(_type: string, filter: { table: string }, callback: (payload: { new: Record<string, unknown> }) => void) { callbacks.push({ table: filter.table, callback }); return channel },
      subscribe() { return channel }
    }
    return channel
  },
  removeChannel: vi.fn()
}
mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useCommunityFriends', () => () => friends)
mockNuxtImport('usePremiumUi', () => () => ({ promptUpgrade: vi.fn() }))
mockNuxtImport('useWidgetRerender', () => () => ({ rerender }))
vi.mock('~/widgets/db', async importOriginal => ({
  ...await importOriginal<object>(),
  getWidgetRecord: record,
  createWidgetRecord: createRecord,
  getWidgetState: vi.fn(async () => ({ todos: ['Private task'] })),
  listWidgetData: vi.fn(async () => []),
  setWidgetState: savedState,
  putWidgetDataItem: savedItem,
  deleteWidgetDataItem: deletedItem
}))
vi.mock('~/sync/outbox', async importOriginal => ({ ...await importOriginal<object>(), flushWidgetOutbox: flushWidget }))
vi.mock('~/sync/replicator', async importOriginal => ({ ...await importOriginal<object>(), applyRemoteRows: applyRows }))

const code = 'export function render() {}'
const row = (key: string, value: unknown, kind: 'state' | 'store' = 'state', rev = 1): DataItem => ({ session_id: 's', key, value, kind, rev, deleted: false, updated_at: '2026-11-15T00:00:00Z', updated_by: 'owner' })
let rows: DataItem[] = []
let sessions: DataSession[] = []
let members: DataSessionInfo['members'] = []
let personalApplied = true
const snapshot = (): DataSessionInfo => ({ id: 's', title: 'Todo', ownerId: 'owner', widgetId: auth.userId.value === 'owner' ? 'w' : null, source: { code }, items: structuredClone(rows), members: structuredClone(members) })
const modal = defineComponent({ props: { open: Boolean }, setup(props, { slots }) { return () => props.open ? h('div', { role: 'dialog' }, slots.content?.()) : null } })
const runtimeStub = defineComponent({ props: ['widgetId', 'code', 'files', 'title'], setup(props) { return () => h('div', { 'data-runtime': props.widgetId }, props.title) } })
const stubs = { UiModal: modal, UiConfirmModal: true, WidgetsRuntime: runtimeStub }
function button(wrapper: Awaited<ReturnType<typeof mountSuspended>>, text: string) {
  const found = wrapper.findAll('button').find((candidate: { text: () => string }) => candidate.text() === text)
  if (!found) throw new Error('Missing button: ' + text + ' in ' + wrapper.text())
  return found
}

beforeEach(() => {
  journals.clear()
  useWidgetDataCollaboration().stop()
  useWidgetDataNotices().value = {}
  auth.userId.value = 'owner'
  callbacks.length = 0
  sessions = []
  members = []
  rows = [row('todos', ['Private task'])]
  personalApplied = true
  syncUser.value = { sub: 'owner' }
  setSyncSession(client as unknown as SupabaseClient, syncUser)
  setStorageMode('cloud')
  vi.clearAllMocks()
  createRecord.mockResolvedValue(undefined)
  flushWidget.mockResolvedValue(true)
  savedState.mockResolvedValue(undefined)
  savedItem.mockResolvedValue(undefined)
  deletedItem.mockResolvedValue(undefined)
  record.mockResolvedValue({ activeVersionId: 'v', versions: [{ id: 'v', code }] })
  fetcher.mockImplementation(async () => {
    members = [{ id: 'friend', name: 'Ada', status: 'pending' }]
    sessions = [{ id: 's', widgetId: 'w', title: 'Todo', ownerId: 'owner', status: 'owner' }]
    return { id: 's' }
  })
  vi.stubGlobal('$fetch', fetcher)
  rpc.mockImplementation(async (name: string, args?: Record<string, unknown>) => {
    if (name === 'widget_data_sessions_list') return { data: structuredClone(sessions), error: null }
    if (name === 'widget_data_info') return { data: snapshot(), error: null }
    if (name === 'widget_data_accessible') return { data: true, error: null }
    if (name === 'widget_data_command') {
      if (args?.p_op === 'accept') sessions = sessions.map(s => ({ ...s, status: 'active' }))
      if (args?.p_op === 'leave') sessions = []
      if (args?.p_op === 'revoke') members = members.map(m => ({ ...m, status: 'revoked' }))
      return { data: null, error: null }
    }
    if (name === 'widget_data_end') {
      const data = { ...snapshot(), personalApplied: personalApplied && args?.p_source_matches !== false, personalDocs: [{ collection: 'state', docId: 'w', data: { widgetId: 'w', state: { todos: rows.find(item => item.key === 'todos')?.value } }, deleted: false, origin: 'widget-data-end', updatedAt: '2026-11-15T00:00:00Z' }] }
      sessions = []; return { data, error: null }
    }
    if (name === 'widget_data_write') {
      const changes = args!.p_updates as DataUpdate[]
      for (const change of changes) {
        const old = rows.find(i => i.kind === change.kind && i.key === change.key)
        if ((old?.rev ?? 0) !== change.expectedRev) return { data: null, error: { code: '40001', message: 'data_conflict' } }
      }
      const committed = changes.map(change => ({ ...row(change.key, change.value, change.kind, change.expectedRev + 1), deleted: !!change.deleted, updated_by: auth.userId.value! }))
      rows = [...rows.filter(i => !committed.some(c => c.kind === i.kind && c.key === i.key)), ...committed]
      return { data: committed, error: null }
    }
    return { data: null, error: null }
  })
})
afterEach(() => { useWidgetDataCollaboration().stop(); __resetOutbox(); setStorageMode('local'); vi.unstubAllGlobals() })

describe('private widget invitation surfaces', () => {
  it('invites a friend from the owner dialog using the saved widget data and revokes access from its roster', async () => {
    const wrapper = await mountSuspended(WidgetDataHost, { global: { stubs } })
    const collaboration = useWidgetDataCollaboration()
    collaboration.invite.value = { widgetId: 'w', title: 'Todo' }
    await flushPromises()
    expect(wrapper.text()).toContain('Ada')
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await button(wrapper, 'Send invitations').trigger('click')
    await flushPromises()
    expect(fetcher).toHaveBeenCalledWith('/api/widgets/data-collab', expect.objectContaining({ body: expect.objectContaining({ widgetId: 'w', profiles: ['friend'], items: [{ kind: 'state', key: 'todos', value: ['Private task'] }] }) }))
    expect(rerender).toHaveBeenCalledWith('w')
    expect(wrapper.text()).toContain('Invited')
    await button(wrapper, 'Revoke access').trigger('click')
    await flushPromises()
    expect(rpc).toHaveBeenCalledWith('widget_data_command', { p_session: 's', p_op: 'revoke', p_profile: 'friend' })
    expect(wrapper.text()).toContain('Revoked')
  })

  it.each(['cloud', 'local'] as const)('accepts an inbox invitation, opens its readonly runtime, and leaves it in %s mode', async mode => {
    setStorageMode(mode)
    auth.userId.value = 'friend'
    syncUser.value = { sub: 'friend' }
    sessions = [{ id: 's', title: 'Todo', ownerId: 'owner', ownerName: 'Vincent', status: 'pending' }]
    const Shell = defineComponent({ setup: () => () => h('main', [h(WidgetDataInbox), h(WidgetDataHost)]) })
    const wrapper = await mountSuspended(Shell, { global: { stubs } })
    await flushPromises()
    expect(wrapper.find('[data-runtime]').exists()).toBe(false)
    await button(wrapper, 'Accept').trigger('click')
    await flushPromises()
    await button(wrapper, 'Open').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-runtime]').attributes('data-runtime')).toBe('shared-data:s')
    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(wrapper.find('[contenteditable]').exists()).toBe(false)
    await button(wrapper, 'Leave').trigger('click')
    await flushPromises()
    expect(useWidgetDataCollaboration().viewing.value).toBeNull()
    expect(wrapper.find('[data-runtime]').exists()).toBe(false)
  })

  it('requires cloud hosting explicitly without changing local storage or issuing an invitation', async () => {
    setStorageMode('local')
    const wrapper = await mountSuspended(WidgetDataHost, { global: { stubs } })
    const collaboration = useWidgetDataCollaboration()
    collaboration.invite.value = { widgetId: 'w', title: 'Todo' }
    await flushPromises()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await button(wrapper, 'Send invitations').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('requires cloud storage')
    expect(fetcher).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()
    expect(flushWidget).not.toHaveBeenCalled()
    expect(storageMode()).toBe('local')
    await button(wrapper, 'Review storage settings').trigger('click')
    expect(useSettings().settingsOpen.value).toBe(true)
    expect(useSettings().settingsTab.value).toBe('security')
    expect(storageMode()).toBe('local')
    expect(collaboration.invite.value).toBeNull()
  })

  it.each([false, true])('keeps cloud end results in an explicit local backup, including retry personalApplied=%s', async alreadyApplied => {
    setStorageMode('local')
    sessions = [{ id: 's', widgetId: 'w', title: 'Todo', ownerId: 'owner', status: 'owner' }]
    rows = [row('todos', ['Guest final edit'], 'state', 5)]
    const original = rpc.getMockImplementation()!
    rpc.mockImplementation((name: string, args?: Record<string, unknown>) => name === 'widget_data_end'
      ? Promise.resolve({ data: { ...snapshot(), personalApplied: alreadyApplied, personalDocs: [] }, error: null })
      : original(name, args))
    const collaboration = useWidgetDataCollaboration()
    await collaboration.command('s', 'end')
    expect(rpc).toHaveBeenCalledWith('widget_data_end', { p_session: 's', p_source_matches: false })
    const backupId = createRecord.mock.calls[0]![0]
    expect(backupId).not.toBe('w')
    expect(savedState).toHaveBeenCalledWith(backupId, { todos: ['Guest final edit'] })
    expect(savedState.mock.calls.every(([id]) => id !== 'w')).toBe(true)
    expect(applyRows).not.toHaveBeenCalled()
    expect(flushWidget).not.toHaveBeenCalled()
    expect(collaboration.conflictBackup.value?.widgetId).toBe(backupId)
    expect(storageMode()).toBe('local')
  })

  it('invalidates owner bindings on local mode and ignores stale metadata until a fresh cloud load', async () => {
    sessions = [{ id: 's', widgetId: 'w', title: 'Todo', ownerId: 'owner', status: 'owner' }]
    const collaboration = useWidgetDataCollaboration()
    await collaboration.load()
    expect(collaboration.bindings.value).toEqual({ w: 's' })
    let resolveList!: (result: unknown) => void
    rpc.mockImplementationOnce(() => new Promise(resolve => { resolveList = resolve }))
    const staleLoad = collaboration.load()
    setStorageMode('local')
    expect(collaboration.bindings.value).toEqual({})
    setStorageMode('cloud')
    expect(collaboration.bindings.value).toEqual({})
    resolveList({ data: [{ id: 'old', widgetId: 'w', title: 'Old session', ownerId: 'owner', status: 'owner' }], error: null })
    await staleLoad
    expect(collaboration.bindings.value).toEqual({})
    await collaboration.load()
    expect(collaboration.bindings.value).toEqual({ w: 's' })
  })

  it('applies the backend CAS result to the same personal ID without enqueueing another blind replacement', async () => {
    rows = [row('todos', ['Private task', 'Last guest edit'], 'state', 7), row('task:a', { done: true }, 'store', 4), { ...row('task:removed', null, 'store', 3), deleted: true }]
    sessions = [{ id: 's', widgetId: 'w', title: 'Todo', ownerId: 'owner', status: 'owner' }]
    const collaboration = useWidgetDataCollaboration()
    await collaboration.load()
    rpc.mockClear()
    const unregister = registerWidgetDataFlush('w', async () => { rows[0] = row('todos', ['Private task', 'Last guest edit', 'Pending owner edit'], 'state', 8) })
    try { await collaboration.command('s', 'end') } finally { unregister() }
    expect(applyRows).toHaveBeenCalledWith([expect.objectContaining({ docId: 'w', data: { widgetId: 'w', state: { todos: ['Private task', 'Last guest edit', 'Pending owner edit'] } } })])
    expect(savedState).not.toHaveBeenCalled()
    expect(savedItem).not.toHaveBeenCalled()
    expect(deletedItem).not.toHaveBeenCalled()
    expect(createRecord).not.toHaveBeenCalled()
    expect(flushWidget).toHaveBeenCalledWith('w', 'owner')
    expect(rpc).toHaveBeenCalledWith('widget_data_end', { p_session: 's', p_source_matches: true })
  })

  it('preserves personal data and creates an explicitly linked backup only when another surface conflicts', async () => {
    personalApplied = false
    rows = [row('todos', ['Last guest edit'], 'state', 7), row('task:a', { done: true }, 'store', 4), { ...row('task:removed', null, 'store', 3), deleted: true }]
    const collaboration = useWidgetDataCollaboration()
    const wrapper = await mountSuspended(WidgetDataHost, { global: { stubs } })
    await collaboration.command('s', 'end')
    await flushPromises()
    const backupId = createRecord.mock.calls[0]![0]
    expect(backupId).not.toBe('w')
    expect(savedState).toHaveBeenCalledWith(backupId, { todos: ['Last guest edit'] })
    expect(savedState.mock.calls.every(([id]) => id !== 'w')).toBe(true)
    expect(savedItem).toHaveBeenCalledWith(expect.objectContaining({ widgetId: backupId, key: 'task:a', value: { done: true } }))
    expect(deletedItem).not.toHaveBeenCalled()
    expect(applyRows).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Both versions have been kept')
    expect(collaboration.conflictBackup.value?.widgetId).toBe(backupId)
    await button(wrapper, 'Open shared backup').trigger('click')
    expect(collaboration.conflictBackup.value).toBeNull()
  })

  it('repairs a failed local hydration on retry using current mobile data without replaying any personal write', async () => {
    const collaboration = useWidgetDataCollaboration()
    applyRows.mockImplementationOnce(() => { throw new Error('Hydration interrupted') })
    await expect(collaboration.command('s', 'end')).rejects.toThrow('Hydration interrupted')
    const current = [{ collection: 'state', docId: 'w', data: { widgetId: 'w', state: { todos: ['Mobile after end'] } }, deleted: false, origin: 'mobile-embed', updatedAt: '2026-11-15T00:00:01Z' }]
    const original = rpc.getMockImplementation()!
    rpc.mockImplementation((name: string, args?: Record<string, unknown>) => name === 'widget_data_end' ? Promise.resolve({ data: { ...snapshot(), personalApplied: true, personalDocs: current }, error: null }) : original(name, args))
    await collaboration.command('s', 'end')
    expect(applyRows).toHaveBeenLastCalledWith(current)
    expect(savedState).not.toHaveBeenCalled()
    expect(savedItem).not.toHaveBeenCalled()
    expect(createRecord).not.toHaveBeenCalled()
    expect(collaboration.conflictBackup.value).toBeNull()
  })

  it('preserves incompatible private code and data while saving the frozen shared version separately', async () => {
    sessions = [{ id: 's', widgetId: 'w', title: 'Todo', ownerId: 'owner', status: 'owner' }]
    record.mockResolvedValue({ activeVersionId: 'v2', versions: [{ id: 'v2', code: "import './private/missing.js'; export function render() {}" }] })
    await expect(useWidgetDataCollaboration().command('s', 'end')).resolves.toBeUndefined()
    expect(rpc).toHaveBeenCalledWith('widget_data_end', { p_session: 's', p_source_matches: false })
    expect(savedState.mock.calls.every(([id]) => id !== 'w')).toBe(true)
    expect(createRecord.mock.calls[0]?.[1]?.[0]?.code).toBe(code)
    expect(useWidgetDataCollaboration().bindings.value).toEqual({})
  })

  it.each(['create', 'end'] as const)('stops %s if the account changes while its personal record is being read', async operation => {
    sessions = [{ id: 's', widgetId: 'w', title: 'Todo', ownerId: 'owner', status: 'owner' }]
    const collaboration = useWidgetDataCollaboration()
    await collaboration.load()
    let resolveRecord!: (record: unknown) => void
    record.mockImplementationOnce(() => new Promise(resolve => { resolveRecord = resolve }))
    const pending = operation === 'end' ? collaboration.command('s', 'end') : collaboration.create('w', 'Todo', ['friend'])
    await vi.waitFor(() => expect(resolveRecord).toBeTypeOf('function'))
    auth.userId.value = 'other-account'
    resolveRecord({ activeVersionId: 'v', versions: [{ id: 'v', code }] })
    await expect(pending).rejects.toThrow('Account changed')
    expect(rpc.mock.calls.some(([name]) => name === 'widget_data_end')).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
    expect(savedState).not.toHaveBeenCalled()
    expect(createRecord).not.toHaveBeenCalled()
  })

  it.each(['account', 'storage-mode', 'cache-owner'] as const)('never hydrates another persistence context after %s changes during the end RPC', async change => {
    const collaboration = useWidgetDataCollaboration()
    let resolveEnd!: (result: unknown) => void
    const original = rpc.getMockImplementation()!
    rpc.mockImplementation((name: string, args?: Record<string, unknown>) => name === 'widget_data_end' ? new Promise(resolve => { resolveEnd = resolve }) : original(name, args))
    const pending = collaboration.command('s', 'end')
    await vi.waitFor(() => expect(resolveEnd).toBeTypeOf('function'))
    if (change === 'account') auth.userId.value = 'other-account'
    else if (change === 'cache-owner') syncUser.value = { sub: 'other-account' }
    else { setStorageMode('local'); setStorageMode('cloud') }
    resolveEnd({ data: { ...snapshot(), ownerId: 'owner', personalApplied: true, personalDocs: [] }, error: null })
    await expect(pending).rejects.toThrow(/changed/)
    expect(applyRows).not.toHaveBeenCalled()
    expect(savedState).not.toHaveBeenCalled()
    expect(createRecord).not.toHaveBeenCalled()
  })
})

describe('shared todo runtime lifecycle', () => {
  it('does not attach cloud owner data to a local same-ID widget while explicit shared viewers still work', async () => {
    const collaboration = useWidgetDataCollaboration()
    sessions = [{ id: 's', widgetId: 'w', title: 'Todo', ownerId: 'owner', status: 'owner' }]
    await collaboration.load()
    setStorageMode('local')
    let local!: ReturnType<typeof useWidgetDataRuntime>, guest!: ReturnType<typeof useWidgetDataRuntime>
    const Widget = defineComponent({ setup() {
      local = useWidgetDataRuntime(() => 'w', () => [{ path: 'index.js', code }])
      guest = useWidgetDataRuntime(() => 'shared-data:s', () => [{ path: 'index.js', code }])
      onBeforeUnmount(() => { local.dispose(); guest.dispose() })
      return () => h('div')
    } })
    await mountSuspended(Widget)
    local.beginFrame(); guest.beginFrame()
    expect(local.sessionId.value).toBeNull()
    expect(local.isBound()).toBe(false)
    expect(await local.state()).toBeNull()
    expect(guest.sessionId.value).toBe('s')
    expect(guest.isBound()).toBe(true)
    expect(await guest.state()).toEqual({ todos: ['Private task'] })
    expect(storageMode()).toBe('local')
  })

  it('finishes an ordinary close save while invalidating queued saves on account change', async () => {
    let now = Date.now()
    // The journal captures its clock at construction, so install the controllable
    // wall clock before mounting either frame; leave task scheduling real.
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      let shared!: ReturnType<typeof useWidgetDataRuntime>
      const Widget = defineComponent({ setup() {
        shared = useWidgetDataRuntime(() => 'shared-data:s', () => [{ path: 'index.js', code }])
        return () => h('div')
      } })
      await mountSuspended(Widget)
      shared.beginFrame()
      await shared.state()
      const closingSave = shared.writeState({ todos: ['Saved just before closing'] })
      const closed = shared.dispose(closingSave)
      await closingSave
      await closed
      // Closing waits for local durability; the original server write may still
      // be pending. Reopening must restore and later synchronize that same edit.
      expect(journals.get('owner:shared-data:s')!.items.find(item => item.key === 'todos')?.value).toEqual(['Saved just before closing'])
      // A second mounted frame belongs to the current actor, not to an account
      // selected while its queued write is awaiting a microtask.
      await mountSuspended(Widget)
      shared.beginFrame()
      expect(await shared.state()).toEqual({ todos: ['Saved just before closing'] })
      // An attempted request keeps its original lease across teardown. Once that
      // bounded lease expires, the reopened client safely resumes the same head.
      now += SHARED_JOURNAL_LEASE_MS + 1
      await shared.drain()
      expect(rows[0]?.value).toEqual(['Saved just before closing'])
      const writes = rpc.mock.calls.filter(([name]) => name === 'widget_data_write').length
      const wrongAccountSave = shared.writeState({ todos: ['Wrong account'] })
      auth.userId.value = 'another-account'
      await expect(wrongAccountSave).rejects.toThrow('access_revoked')
      expect(rpc.mock.calls.filter(([name]) => name === 'widget_data_write')).toHaveLength(writes)
      await shared.dispose()
    } finally { clock.mockRestore() }
  })

  it('keeps an unsaved draft across remote updates, applies only on request, detects stale writes and closes revoked access', async () => {
    auth.userId.value = 'friend'
    const draft = ref('')
    let shared!: ReturnType<typeof useWidgetDataRuntime>
    const read = async () => { shared.beginFrame(); const state = await shared.state(); draft.value = (state?.todos as string[]).join('\n') }
    const Widget = defineComponent({
      setup() {
        shared = useWidgetDataRuntime(() => 'shared-data:s', () => [{ path: 'index.js', code }])
        rerender.mockImplementation(() => { void read() })
        void read()
        onBeforeUnmount(() => shared.dispose())
        return () => h('div', [h('textarea', { value: draft.value, onInput: (event: Event) => { draft.value = (event.target as HTMLTextAreaElement).value } }), h(WidgetDataNotice, { widgetId: 'shared-data:s' })])
      }
    })
    const wrapper = await mountSuspended(Widget)
    await flushPromises()
    await wrapper.get('textarea').setValue('My unsaved draft')
    rows = [row('todos', ['New remote task'], 'state', 2)]
    callbacks.filter(c => c.table === 'widget_data_items').forEach(c => c.callback({ new: { updated_by: 'owner' } }))
    await nextTick()
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('My unsaved draft')
    expect(rerender).not.toHaveBeenCalled()
    // Accepted edits are saved locally even when their original remote revision
    // conflicts. They must remain recoverable without overwriting remote data.
    await shared.writeState({ todos: ['My unsaved draft'] })
    await expect(shared.drain()).rejects.toThrow(/review/)
    expect((await shared.checkpoint()).status).toBe('conflict')
    expect(rows[0]?.value).toEqual(['New remote task'])
    expect(journals.get('friend:shared-data:s')!.items.find(item => item.key === 'todos')?.value).toEqual(['My unsaved draft'])
    await nextTick()
    expect(wrapper.get('[role="status"]').text()).toContain('changed')
    await button(wrapper, 'Apply latest shared data (reloads this widget)').trigger('click')
    await flushPromises()
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('My unsaved draft')
    expect((await shared.checkpoint()).status).toBe('conflict')
    // A plain reload cannot discard an accepted durable draft. The host's
    // explicit Use remote choice resolves it before requesting that reload.
    await shared.resolvePersistence('remote')
    rerender('shared-data:s')
    await flushPromises()
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('New remote task')
    await shared.writeState({ todos: ['New remote task', 'Mine'] })
    await shared.drain()
    expect(rows[0]).toMatchObject({ rev: 3, value: ['New remote task', 'Mine'] })
    callbacks.filter(c => c.table === 'widget_data_members').forEach(c => c.callback({ new: { profile_id: 'friend', status: 'revoked' } }))
    await nextTick()
    expect(wrapper.get('[role="status"]').text()).toMatch(/access/i)
    expect(wrapper.findAll('button')).toHaveLength(0)
    const writes = rpc.mock.calls.filter(([name]) => name === 'widget_data_write').length
    await expect(shared.writeState({ todos: ['Unauthorized'] })).rejects.toThrow()
    expect(rpc.mock.calls.filter(([name]) => name === 'widget_data_write')).toHaveLength(writes)
  })
})
