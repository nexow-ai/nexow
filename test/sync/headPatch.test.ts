// @vitest-environment node
import 'fake-indexeddb/auto'
//
// Widget heads are merged field by field, never re-uploaded whole from a possibly stale copy.
//
// THE BUG. Every head writer (draft, title/meta, icon, venues, data calls, the active-version
// pointer...) built the WHOLE head from this device's cache and upserted it. A device that had
// not yet seen another device's newer head (offline, backgrounded, a missed realtime event)
// therefore wrote its OLD active-version pointer, title and lineage back over the newer ones.
// To the user: edits "did not sync", a widget reverted, or came up empty on the phone.
//
// The "server" below implements the same merge as the SQL function patch_user_doc
// (supabase/migrations/20261117190000_patch_user_doc.sql, exercised for real in
// test/sql/patchUserDoc.sql), so these tests pin the CLIENT's half of the contract.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import { cacheGet, cacheSet, __resetDocCache } from '~/sync/cache'
import { applyHeadPatch, enqueueHeadPatch, flushOutboxUntilEmpty, pendingHeadPatch, __resetOutbox } from '~/sync/outbox'
import { __resetCloudDb } from '~/sync/cloudDb'
import { applyRemoteRows } from '~/sync/replicator'
import { addVersion, setActiveVersion, setWidgetDraft, setWidgetMeta } from '~/widgets/db'

vi.mock('~/widgets/dataCollab/archiveBinding', () => ({ assertWidgetUsesPrivateData: vi.fn(async () => {}) }))

const USER = 'cloud-test-user'

interface Row { data: Record<string, unknown> | null, deleted: boolean }
/** user_docs as the server holds it. */
const server = new Map<string, Row>()
const key = (collection: string, id: string) => `${collection}\0${id}`
const calls: { kind: 'upsert' | 'rpc', collection: string, id: string }[] = []
let rpcMissing = false

const client = {
  auth: {
    getSession: async () => ({
      data: { session: { user: { id: USER }, access_token: 'a', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600 } },
      error: null
    }),
    refreshSession: async () => ({ data: { session: null }, error: null })
  },
  from: () => ({
    upsert: async (rows: { collection: string, doc_id: string, data: Record<string, unknown> | null, deleted: boolean }[]) => {
      for (const r of rows) {
        calls.push({ kind: 'upsert', collection: r.collection, id: r.doc_id })
        server.set(key(r.collection, r.doc_id), { data: r.data, deleted: r.deleted })
      }
      return { error: null }
    }
  }),
  rpc: async (name: string, a: { p_collection: string, p_doc_id: string, p_set: Record<string, unknown>, p_unset: string[], p_create: Record<string, unknown> | null }) => {
    if (name !== 'patch_user_doc' || rpcMissing) return { error: { message: 'not found', code: 'PGRST202' }, status: 404 }
    calls.push({ kind: 'rpc', collection: a.p_collection, id: a.p_doc_id })
    const k = key(a.p_collection, a.p_doc_id)
    const row = server.get(k)
    if (row?.deleted) return { error: null } // a tombstone is never resurrected
    if (!row) {
      if (a.p_create) server.set(k, { data: applyHeadPatch(a.p_create, { set: a.p_set, unset: a.p_unset }), deleted: false })
      return { error: null }
    }
    row.data = applyHeadPatch(row.data, { set: a.p_set, unset: a.p_unset })
    return { error: null }
  }
} as unknown as SupabaseClient

const head = (id: string) => server.get(key('widget', id))?.data as Record<string, unknown> | undefined
const BASE_MS = new Date('2026-07-14T00:00:00.000Z').getTime()

beforeEach(async () => {
  await Promise.all([import('~/widgets/mobilePersistence/snapshot'), import('~/widgets/mobilePersistence/indexedDb')])
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(BASE_MS)
  server.clear()
  calls.length = 0
  rpcMissing = false
  __resetDocCache()
  __resetOutbox()
  __resetCloudDb()
  setSyncSession(client, ref({ sub: USER }))
  setStorageMode('cloud')
})

afterEach(() => {
  setStorageMode('local')
  __resetDocCache()
  __resetOutbox()
  __resetCloudDb()
  vi.useRealTimers()
})

/** The head another device wrote: newer pointer, newer title, an icon this device never saw. */
function seedNewerServerHead() {
  server.set(key('widget', 'w1'), {
    deleted: false,
    data: {
      widgetId: 'w1', versions: [], activeVersionId: 'v-new', lineage: { id: 'L', createdAt: 1 },
      meta: { title: 'Newer title' }, icon: { kind: 'glyph', name: 'rocket' }
    }
  })
}
/** This device's stale copy of the same head. */
function seedStaleLocalHead() {
  cacheSet('widget', 'w1', { widgetId: 'w1', versions: [], activeVersionId: 'v-old', meta: { title: 'Old title' } })
}

describe('a stale device can only change what it changed', () => {
  it('typing a draft does not write the old active-version pointer, title or icon back', async () => {
    seedNewerServerHead()
    seedStaleLocalHead()

    await setWidgetDraft('w1', 'half-written prompt')
    expect(await flushOutboxUntilEmpty()).toBe(true)

    expect(head('w1')).toMatchObject({
      draft: 'half-written prompt',
      activeVersionId: 'v-new',
      meta: { title: 'Newer title' },
      icon: { kind: 'glyph', name: 'rocket' },
      lineage: { id: 'L' }
    })
    expect(calls.filter((c) => c.collection === 'widget').map((c) => c.kind)).toEqual(['rpc']) // never a whole-head upsert
  })

  it('committing a version moves the pointer and lineage but leaves the rest of the head alone', async () => {
    seedNewerServerHead()
    seedStaleLocalHead()

    const v = await addVersion('w1', { prompt: 'make it blue', code: 'export function render(){}' })
    expect(await flushOutboxUntilEmpty()).toBe(true)

    expect(head('w1')).toMatchObject({ activeVersionId: v.id, meta: { title: 'Newer title' }, icon: { name: 'rocket' } })
    // ...and the version itself is its own doc, so nothing of the history is rewritten
    expect(server.get(key('widget-version', `w1:${v.id}`))).toBeDefined()
  })

  it('restoring an older version is an explicit pointer change and does land', async () => {
    seedNewerServerHead()
    const v1 = await addVersion('w1', { prompt: 'one', code: 'a' })
    const v2 = await addVersion('w1', { prompt: 'two', code: 'b' })
    await setActiveVersion('w1', v1.id)
    expect(await flushOutboxUntilEmpty()).toBe(true)
    expect(head('w1')!.activeVersionId).toBe(v1.id)
    expect(v2.id).not.toBe(v1.id)
  })

  it('merges several pending edits to one head into a single patch', async () => {
    seedNewerServerHead()
    seedStaleLocalHead()
    await setWidgetDraft('w1', 'a')
    await setWidgetDraft('w1', 'ab')
    await setWidgetMeta('w1', { title: 'Renamed here', description: '', category: '', tags: [] })
    expect(await flushOutboxUntilEmpty()).toBe(true)
    expect(calls.filter((c) => c.collection === 'widget')).toHaveLength(1)
    expect(head('w1')).toMatchObject({ draft: 'ab', meta: { title: 'Renamed here' }, activeVersionId: 'v-new' })
  })

  it('clearing a field removes just that field', async () => {
    seedNewerServerHead()
    seedStaleLocalHead()
    await setWidgetDraft('w1', 'something')
    expect(await flushOutboxUntilEmpty()).toBe(true)
    await setWidgetDraft('w1', '')
    expect(await flushOutboxUntilEmpty()).toBe(true)
    expect(head('w1')).not.toHaveProperty('draft')
    expect(head('w1')!.activeVersionId).toBe('v-new')
  })
})

describe('what a patch must never do', () => {
  it('does not bring back a widget that was deleted elsewhere', async () => {
    server.set(key('widget', 'w1'), { data: null, deleted: true })
    seedStaleLocalHead()
    await setWidgetDraft('w1', 'zombie')
    expect(await flushOutboxUntilEmpty()).toBe(true)
    expect(server.get(key('widget', 'w1'))).toEqual({ data: null, deleted: true })
  })

  it('creates the head for a brand-new widget (a chat or draft before its first build)', async () => {
    await setWidgetDraft('fresh', 'first words')
    expect(await flushOutboxUntilEmpty()).toBe(true)
    expect(head('fresh')).toMatchObject({ widgetId: 'fresh', draft: 'first words', activeVersionId: null })
  })

  it('falls back to a whole-row write when the database has no patch function yet', async () => {
    rpcMissing = true // client deployed before the migration
    seedStaleLocalHead()
    await setWidgetDraft('w1', 'still saved')
    expect(await flushOutboxUntilEmpty()).toBe(true)
    expect(head('w1')).toMatchObject({ draft: 'still saved' })
  })
})

describe('an incoming remote head is applied, with the local patch laid back on top', () => {
  it('shows the newer pointer from the other device AND the draft still being typed here', async () => {
    seedStaleLocalHead()
    enqueueHeadPatch('widget', 'w1', { set: { draft: 'typing here' }, unset: [] })
    expect(pendingHeadPatch('widget', 'w1')).toMatchObject({ set: { draft: 'typing here' } })

    applyRemoteRows([{
      collection: 'widget', docId: 'w1', deleted: false, origin: 'other-device', updatedAt: '2026-07-14T00:00:05.000Z',
      data: { widgetId: 'w1', versions: [], activeVersionId: 'v-new', meta: { title: 'Newer title' } }
    }] as never)

    expect(cacheGet('widget', 'w1')).toMatchObject({ activeVersionId: 'v-new', meta: { title: 'Newer title' }, draft: 'typing here' })
  })

  it('still shadows a remote row while a WHOLE write is pending (a brand-new widget)', async () => {
    cacheSet('widget', 'w2', { widgetId: 'w2', versions: [], activeVersionId: null })
    await addVersion('w2', { prompt: 'one', code: 'a' }) // creates; head goes as a patch with create
    // a whole tombstone is the other whole-write case: it must keep winning over a remote row
    const { deleteWidgetRecord } = await import('~/widgets/db')
    await deleteWidgetRecord('w2')
    applyRemoteRows([{
      collection: 'widget', docId: 'w2', deleted: false, origin: 'other', updatedAt: '2026-07-14T00:00:05.000Z',
      data: { widgetId: 'w2', versions: [], activeVersionId: 'x' }
    }] as never)
    expect(cacheGet('widget', 'w2')).toBeUndefined()
  })
})
