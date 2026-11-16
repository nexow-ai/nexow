// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { DurableSharedRuntime } from '~/widgets/dataCollab/durableRuntime'
import { SharedWidgetJournal, type SharedJournalRecord, type SharedJournalStorage } from '~/widgets/dataCollab/durableJournal'
import { stateOf, type DataItem, type DataSessionInfo, type DataUpdate } from '~/widgets/dataCollab/contracts'

const SESSION = '10000000-0000-4000-8000-000000000001'
const CODE = 'export function render(){}'
const row = (value: unknown, rev = 1, by = 'alice'): DataItem => ({ session_id: SESSION, kind: 'state', key: 'draft', value, rev, deleted: false, updated_at: '2026-11-16T12:00:00Z', updated_by: by })
const info = (items = [row('old')]): DataSessionInfo => ({ id: SESSION, title: 'Shared work', ownerId: 'owner', widgetId: 'source-widget', source: { code: CODE }, items, members: [] })
function fixture() {
  // A cache seed stands for a previous successful, authorized server read.
  let record: SharedJournalRecord | null = { schema: 2, ownerId: 'alice', widgetId: 'shared-data:' + SESSION, sessionId: SESSION,
    sourceWidgetId: 'source-widget', sequence: 1, initialized: true, snapshot: info(), items: info().items, pending: [] }
  let remote = info()
  let online = false
  let auth = true
  let lostReply = false
  const fault = vi.fn()
  const storage: SharedJournalStorage = {
    read: async () => record ? structuredClone(record) : null,
    compareAndSet: async (_owner, _scope, sequence, next) => {
      if ((record?.sequence ?? null) !== sequence) return false
      record = structuredClone(next); return true
    }
  }
  const rpc = vi.fn(async (name: string, params?: Record<string, unknown>) => {
    if (!online) return { data: null, error: { message: 'offline' } }
    if (!auth) return { data: null, error: { message: 'access_revoked', code: '42501' } }
    if (name === 'widget_data_info') return { data: structuredClone(remote), error: null }
    const updates = params!.p_updates as DataUpdate[]
    if (updates.some(update => (remote.items.find(item => item.kind === update.kind && item.key === update.key)?.rev ?? 0) !== update.expectedRev)) return { data: null, error: { message: 'data_conflict', code: '40001' } }
    const rows = updates.map(update => ({ session_id: SESSION, kind: update.kind, key: update.key, value: update.deleted ? null : update.value,
      rev: update.expectedRev + 1, deleted: !!update.deleted, updated_at: '2026-11-16T12:01:00Z', updated_by: 'alice' }))
    const byId = new Map(remote.items.map(item => [item.kind + ':' + item.key, item]))
    for (const item of rows) byId.set(item.kind + ':' + item.key, item)
    remote = { ...remote, items: [...byId.values()] }
    if (lostReply) { lostReply = false; return { data: null, error: { message: 'reply lost' } } }
    return { data: rows, error: null }
  })
  const journal = new SharedWidgetJournal(storage, 'alice', SESSION)
  const runtime = () => new DurableSharedRuntime({ ownerId: 'alice', sessionId: SESSION, client: { rpc }, files: () => [{ path: 'index.js', code: CODE }], valid: () => true, storage, native: false, snapshot: () => info(), fault })
  return { storage, journal, rpc, fault, runtime, online: () => { online = true }, revoke: () => { auth = false }, loseReply: () => { lostReply = true }, remote: () => remote, setRemote: (value: DataSessionInfo) => { remote = value } }
}

describe('durable shared runtime', () => {
  it('preserves generic data offline, reopens it before boot, then syncs the original CAS batch', async () => {
    const f = fixture(), first = f.runtime()
    expect(stateOf((await first.info()).items)).toEqual({ draft: 'old' })
    const updates: DataUpdate[] = [{ kind: 'state', key: 'draft', value: { task: 'my work', extra: ['all', 'JSON'] }, expectedRev: 1 }]
    await first.commit(updates)
    await first.sync()
    expect(await first.checkpoint()).toMatchObject({ durable: true, status: 'pending' })
    expect((await f.journal.read())!.pending[0]!.updates).toEqual(updates)
    first.dispose()
    const reopened = f.runtime()
    expect(stateOf((await reopened.info()).items)).toEqual({ draft: { task: 'my work', extra: ['all', 'JSON'] } })
    f.online()
    await reopened.drain()
    expect(stateOf(f.remote().items)).toEqual({ draft: { task: 'my work', extra: ['all', 'JSON'] } })
    expect(await reopened.checkpoint()).toMatchObject({ durable: true, status: 'saved' })
    expect(f.rpc.mock.calls.filter(([name]) => name === 'widget_data_write')).toHaveLength(1)
    reopened.dispose()
  })

  it('does not issue a duplicate write when the first server acknowledgement was lost', async () => {
    const f = fixture(), runtime = f.runtime()
    await runtime.info()
    f.online(); f.loseReply()
    await runtime.commit([{ kind: 'state', key: 'draft', value: 'mine', expectedRev: 1 }])
    await runtime.drain()
    expect(f.rpc.mock.calls.filter(([name]) => name === 'widget_data_write')).toHaveLength(1)
    expect(f.remote().items[0]).toMatchObject({ value: 'mine', rev: 2 })
    expect((await f.journal.read())!.pending).toEqual([])
    runtime.dispose()
  })

  it('retains local data and the old revision on a peer conflict without any blind replay', async () => {
    const f = fixture(), runtime = f.runtime()
    await runtime.info()
    await runtime.commit([{ kind: 'state', key: 'draft', value: 'mine', expectedRev: 1 }])
    await runtime.sync()
    f.setRemote(info([row('peer change', 2, 'bob')])); f.online()
    await expect(runtime.drain()).rejects.toThrow(/review/)
    const record = (await f.journal.read())!
    expect(stateOf(record.items)).toEqual({ draft: 'mine' })
    expect(record.pending[0]!.updates[0]!.expectedRev).toBe(1)
    expect(record.conflict!.items[0]).toMatchObject({ value: 'peer change', rev: 2 })
    expect(f.rpc.mock.calls.filter(([name]) => name === 'widget_data_write')).toHaveLength(0)
    expect(f.fault).toHaveBeenCalledWith(expect.objectContaining({ code: '40001' }))
    runtime.dispose()
  })

  it('keeps pending data after permission loss and never writes to personal storage', async () => {
    const f = fixture(), runtime = f.runtime()
    await runtime.info()
    await runtime.commit([{ kind: 'store', key: 'todo', value: { done: false }, expectedRev: 0 }])
    await runtime.sync()
    f.online(); f.revoke()
    await expect(runtime.drain()).rejects.toThrow(/access_revoked/)
    const record = (await f.journal.read())!
    expect(record.widgetId).toBe('shared-data:' + SESSION)
    expect(record.failure?.kind).toBe('auth')
    expect(record.pending[0]!.updates[0]).toMatchObject({ kind: 'store', key: 'todo', expectedRev: 0 })
    expect(f.rpc.mock.calls.every(([name]) => name === 'widget_data_info')).toBe(true)
    runtime.dispose()
  })

  it('blocks changed code before replay while preserving the shared destination and local batch', async () => {
    const f = fixture(), runtime = f.runtime()
    await runtime.info()
    await runtime.commit([{ kind: 'state', key: 'draft', value: 'mine', expectedRev: 1 }]); await runtime.sync()
    f.setRemote({ ...info(), source: { code: 'export function render(){/* changed */}' } }); f.online()
    await expect(runtime.drain()).rejects.toThrow(/code_changed/)
    expect((await f.journal.read())!.failure?.kind).toBe('fatal')
    expect(f.rpc.mock.calls.filter(([name]) => name === 'widget_data_write')).toHaveLength(0)
    runtime.dispose()
  })

  it('does not acknowledge an edit until its local CAS is durable', async () => {
    const f = fixture()
    await f.journal.seed(info())
    let release!: () => void, staged!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    const stageStarted = new Promise<void>(resolve => { staged = resolve })
    const storage: SharedJournalStorage = { read: f.storage.read, compareAndSet: async (...args) => {
      if (args[3].pending.length) { staged(); await blocked }
      return f.storage.compareAndSet(...args)
    } }
    const runtime = new DurableSharedRuntime({ ownerId: 'alice', sessionId: SESSION, client: { rpc: f.rpc }, files: () => [{ path: 'index.js', code: CODE }], valid: () => true, storage, native: false, fault: f.fault })
    let accepted = false
    const pending = runtime.commit([{ kind: 'state', key: 'draft', value: 'saved', expectedRev: 1 }]).then(() => { accepted = true })
    await stageStarted
    expect(accepted).toBe(false)
    expect((await f.journal.read())!.pending).toHaveLength(0)
    release(); await pending
    expect((await f.journal.read())!.pending).toHaveLength(1)
    runtime.dispose()
  })
})
