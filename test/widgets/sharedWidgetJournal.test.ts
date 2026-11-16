// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { stateOf, type DataItem, type DataSessionInfo } from '~/widgets/dataCollab/contracts'
import { equivalentSharedAck, SharedWidgetJournal, validateSharedJournalRecord, type SharedJournalRecord, type SharedJournalStorage } from '~/widgets/dataCollab/durableJournal'

const SESSION = '10000000-0000-4000-8000-000000000001'
const row = (key: string, value: unknown, rev = 1, by = 'alice'): DataItem => ({ session_id: SESSION, kind: 'state', key, value, rev, deleted: false, updated_at: '2026-11-16T12:00:00Z', updated_by: by })
const info = (items: DataItem[] = [row('draft', 'old')]): DataSessionInfo => ({ id: SESSION, title: 'Shared tasks', ownerId: 'owner', widgetId: 'source-widget', source: { code: 'render()' }, items, members: [] })
const copy = <T>(value: T): T => structuredClone(value)
function memory() {
  let stored: SharedJournalRecord | null = null
  const storage: SharedJournalStorage = {
    read: async () => stored ? copy(stored) : null,
    compareAndSet: async (_owner, _widget, sequence, next) => {
      if ((stored?.sequence ?? null) !== sequence) return false
      stored = copy(next); return true
    }
  }
  let id = 0
  return { storage, journal: () => new SharedWidgetJournal(storage, 'alice', SESSION, () => 1000, () => `operation-${++id}`) }
}

describe('shared durable journal', () => {
  it('reopens the original atomic state batch and local values after a process restart', async () => {
    const fixture = memory(), journal = fixture.journal()
    await journal.seed(info([row('draft', 'old'), row('filter', 'all')]))
    const updates = [{ kind: 'state' as const, key: 'draft', value: 'edited', expectedRev: 1 }, { kind: 'state' as const, key: 'filter', value: 'mine', expectedRev: 1 }]
    await journal.stage(updates)
    const reopened = await fixture.journal().read()
    expect(reopened).toMatchObject({ schema: 2, ownerId: 'alice', widgetId: 'shared-data:' + SESSION, sourceWidgetId: 'source-widget', pending: [{ updates, attempted: false }] })
    expect(stateOf(reopened!.items)).toEqual({ draft: 'edited', filter: 'mine' })
    expect(reopened!.snapshot.items.map(item => item.rev)).toEqual([1, 1])
    expect(await fixture.journal().checkpoint()).toMatchObject({ durable: true, status: 'pending' })
  })

  it('keeps attempted batches unchanged and acknowledges only the head before newer local changes', async () => {
    const fixture = memory(), journal = fixture.journal()
    await journal.seed(info())
    await journal.stage([{ kind: 'state', key: 'draft', value: 'first', expectedRev: 1 }])
    const head = await journal.claim('frame-one')
    await journal.stage([{ kind: 'state', key: 'draft', value: 'second', expectedRev: 2 }])
    const before = await fixture.journal().read()
    expect(before!.pending[0]).toEqual({ ...head, attempted: true })
    await journal.acknowledge(head!.id, [row('draft', 'first', 2)])
    const after = await journal.read()
    expect(stateOf(after!.items)).toEqual({ draft: 'second' })
    expect(after!.pending[0]!.updates[0]).toMatchObject({ value: 'second', expectedRev: 2 })
    expect(after!.snapshot.items[0]).toMatchObject({ value: 'first', rev: 2 })
  })

  it('does not let another frame duplicate a leased batch and preserves the receipt after lease expiry', async () => {
    let now = 1000
    const fixture = memory()
    const journal = new SharedWidgetJournal(fixture.storage, 'alice', SESSION, () => now, () => 'operation-one')
    await journal.seed(info())
    await journal.stage([{ kind: 'state', key: 'draft', value: 'mine', expectedRev: 1 }])
    const first = await journal.claim('first-frame')
    expect(await journal.claim('second-frame')).toBeNull()
    now += 31_000
    expect(await journal.claim('second-frame')).toEqual(first)
  })

  it('retains stale local edits as an explicit conflict without rebasing their expected revisions', async () => {
    const fixture = memory(), journal = fixture.journal()
    await journal.seed(info([row('draft', 'remote', 2, 'bob')]))
    await journal.stage([{ kind: 'state', key: 'draft', value: 'mine', expectedRev: 1 }])
    expect(await journal.claim('frame')).toBeNull()
    const record = await journal.read()
    expect(record!.pending[0]!.updates[0]!.expectedRev).toBe(1)
    expect(stateOf(record!.items)).toEqual({ draft: 'mine' })
    expect(record!.conflict!.items[0]).toMatchObject({ value: 'remote', rev: 2 })
    expect(await journal.checkpoint()).toMatchObject({ durable: true, status: 'conflict' })
  })

  it('refuses schema-one, corrupt data and another viewer/session instead of replacing them with defaults', async () => {
    const fixture = memory(), journal = fixture.journal()
    await journal.seed(info())
    const record = await journal.read()
    expect(() => validateSharedJournalRecord({ ...record, schema: 1 }, 'alice', SESSION)).toThrow(/kept/)
    expect(() => validateSharedJournalRecord(record, 'bob', SESSION)).toThrow(/kept/)
    expect(() => validateSharedJournalRecord({ ...record, pending: [{ id: 'operation-one', updates: [], attempted: false }] }, 'alice', SESSION)).toThrow(/kept/)
  })

  it('rebases original per-key payloads only after an explicit local choice and keeps unrelated peer data', async () => {
    const fixture = memory(), journal = fixture.journal()
    await journal.seed(info())
    await journal.stage([{ kind: 'state', key: 'draft', value: 'mine', expectedRev: 1 }])
    const oldId = (await journal.read())!.pending[0]!.id
    const authoritative = info([row('draft', 'peer', 2, 'bob'), row('peer-only', 'keep', 1, 'bob')])
    await journal.fail(oldId, undefined, authoritative.items)
    expect(await journal.claim('frame')).toBeNull()
    const chosen = await journal.resolve('local', authoritative)
    expect(stateOf(chosen.items)).toEqual({ draft: 'mine', 'peer-only': 'keep' })
    expect(chosen.pending[0]).toMatchObject({ attempted: false, updates: [{ kind: 'state', key: 'draft', value: 'mine', expectedRev: 2 }] })
    expect(chosen.pending[0]!.id).not.toBe(oldId)
    const remote = await journal.resolve('remote', authoritative)
    expect(remote.pending).toEqual([])
    expect(stateOf(remote.items)).toEqual({ draft: 'peer', 'peer-only': 'keep' })
  })
})

describe('shared lost acknowledgement equivalence', () => {
  it('accepts only the same viewer, exact next revision and structurally equal value', () => {
    const updates = [{ kind: 'state' as const, key: 'draft', value: { a: 1, b: 2 }, expectedRev: 1 }]
    expect(equivalentSharedAck(updates, [row('draft', { b: 2, a: 1 }, 2)], 'alice')).not.toBeNull()
    expect(equivalentSharedAck(updates, [row('draft', { a: 1, b: 2 }, 2, 'bob')], 'alice')).toBeNull()
    expect(equivalentSharedAck(updates, [row('draft', { a: 1, b: 2 }, 3)], 'alice')).toBeNull()
    expect(equivalentSharedAck(updates, [row('draft', { a: 3, b: 2 }, 2)], 'alice')).toBeNull()
    expect(equivalentSharedAck(updates, [], 'alice')).toBeNull()
  })
})
