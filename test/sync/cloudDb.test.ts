// @vitest-environment node
import 'fake-indexeddb/auto'
//
// The CLOUD driver behind the widget/link/usage store surface, exercised through
// the PUBLIC modules (~/widgets/db, ~/widgets/db/linkDb, ~/account/usageDb) so the
// isCloudMode() dispatch is part of what's under test. cloudDb only touches the
// in-memory doc cache + the outbox, so node is enough: setStorageMode('cloud'),
// stub the session user ref (enqueueDoc no-ops without a uid), and never flush
// (syncClient() is null, and fake timers keep the debounce tiers from firing).
//
// Semantics pinned here, mirroring the IndexedDB driver:
//  * a widget is stored as THREE collections — the 'widget' head plus one
//    'widget-version' and one 'widget-chat' doc per entry — and getWidgetRecord
//    assembles them back into a normal WidgetRecord, so callers never see the split;
//  * version history is append-only and UNCAPPED here (each version is its own
//    immutable doc); only the IndexedDB driver, whose record is a single row, prunes;
//  * a widget delete cascades: record + state + thumbnail + links by EITHER endpoint;
//  * recycle snapshot/restore round-trips record + state + links;
//  * reads CLONE (mutating a returned record never changes the next read);
//  * usage reads are newest-first and read-capped (writes deliberately aren't);
//  * importWidgetDb is REPLACE semantics — docs absent from the dump are tombstoned.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reactive, ref } from 'vue'
// Cloud data-store unit tests use an authoritative no-binding result. Shared
// role/RLS and source checks have their own archiveBinding integration suite.
vi.mock('~/widgets/dataCollab/archiveBinding', () => ({ assertWidgetUsesPrivateData: vi.fn(async () => {}) }))
import type { SupabaseClient } from '@supabase/supabase-js'
import type { DocCollection } from '~/sync/docTypes'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import { cacheGetAll, cacheSet, __resetDocCache } from '~/sync/cache'
import { hasPendingWrite, pendingWrites, __resetOutbox } from '~/sync/outbox'
import { __resetCloudDb } from '~/sync/cloudDb'
import {
  armDeferredHydration,
  setDeferredHydrator,
  __resetHydrationGate
} from '~/sync/hydrationGate'
import { MAX_CHAT_MESSAGES } from '~/widgets/db/prune'
import {
  addVersion,
  createWidgetRecord,
  deleteLibraryEntry,
  deleteWidgetRecord,
  getActiveVersion,
  getGroupLibrary,
  getLibrary,
  getThumbnail,
  getWidgetRecord,
  getWidgetState,
  exportWidgetDb,
  importWidgetDb,
  renameGroupLibraryEntry,
  renameLibraryEntry,
  restoreWidgetFromRecycle,
  saveGroupToLibrary,
  saveThumbnail,
  saveToLibrary,
  setActiveVersion,
  setWidgetChat,
  setWidgetState,
  listWidgetData,
  putWidgetDataItem,
  snapshotWidgetForRecycle,
  deleteGroupLibraryEntry,
  type WidgetChatMessage,
  type WidgetVersion
} from '~/widgets/db'
import { addLink, getAllLinks, getLinksForWidget } from '~/widgets/db/linkDb'
import { addAttachment, getAllAttachments } from '~/widgets/db/attachmentDb'
import { addUsageEvent, clearUsageEvents, getUsageEvents, type UsageEvent } from '~/account/usageDb'
import {
  addNoticeEvent,
  clearNoticeEvents,
  getNoticeEvents,
  MAX_NOTICE_EVENTS,
  type NoticeInput
} from '~/account/noticeDb'

// ---------------------------------------------------------------------------------
// Harness: cloud mode + a signed-in claims ref. The client is null on purpose —
// flushes (which we never trigger) skip quietly, so nothing leaves the process.
// ---------------------------------------------------------------------------------

const user = ref<{ sub?: string; id?: string } | null>(null)

const BASE_MS = new Date('2026-07-14T00:00:00.000Z').getTime()
let now = BASE_MS

/** Advance the (faked) wall clock so updatedAt/time orderings are deterministic. */
function tick(ms = 1): void {
  now += ms
  vi.setSystemTime(now)
}

function usageInput(label: string): Omit<UsageEvent, 'id' | 'time'> {
  return {
    kind: 'widget',
    mode: 'private',
    model: 'claude-test',
    label,
    usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }
  }
}

beforeEach(async () => {
  // Archives now read the canonical journal lazily. Load that graph before the
  // fake clock, and leave setImmediate real so IndexedDB transactions advance.
  await Promise.all([import('~/widgets/mobilePersistence/snapshot'), import('~/widgets/mobilePersistence/indexedDb')])
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  now = BASE_MS
  vi.setSystemTime(now)
  __resetDocCache()
  __resetOutbox()
  __resetCloudDb()
  user.value = { sub: 'cloud-test-user' }
  setSyncSession(null as unknown as SupabaseClient, user)
  setStorageMode('cloud')
})

afterEach(() => {
  setStorageMode('local')
  __resetDocCache()
  __resetOutbox()
  __resetCloudDb()
  vi.useRealTimers()
})

// ---------------------------------------------------------------------------------
// Widget records: versions, active pointer, chat
// ---------------------------------------------------------------------------------

describe('widget records (cloud dispatch)', () => {
  it('addVersion creates the record, appends, and moves the active pointer', async () => {
    const v1 = await addVersion('w1', { prompt: 'first', code: 'code-1' })
    let rec = await getWidgetRecord('w1')
    expect(rec).toBeDefined()
    expect(rec!.versions).toHaveLength(1)
    expect(rec!.activeVersionId).toBe(v1.id)

    tick()
    const v2 = await addVersion('w1', { prompt: 'second', code: 'code-2', parentId: v1.id })
    rec = await getWidgetRecord('w1')
    expect(rec!.versions.map((v) => v.prompt)).toEqual(['first', 'second'])
    expect(rec!.activeVersionId).toBe(v2.id)

    const active = await getActiveVersion('w1')
    expect(active).toMatchObject({ id: v2.id, code: 'code-2', parentId: v1.id })

    // Rollback via setActiveVersion; an unknown version id is a no-op.
    await setActiveVersion('w1', v1.id)
    expect((await getActiveVersion('w1'))!.id).toBe(v1.id)
    await setActiveVersion('w1', 'no-such-version')
    expect((await getActiveVersion('w1'))!.id).toBe(v1.id)

    // The mutation entered the outbox (it will flush as a batched upsert).
    expect(hasPendingWrite('widget', 'w1')).toBe(true)
  })

  // Version history in CLOUD mode is append-only and NOT capped, because each version is
  // its own immutable doc ('widget-version'). Three reasons this is the right contract:
  //
  //  * Immutable, attributable history is a product requirement. A retention rule that
  //    deletes the oldest versions deletes the genesis version — the one carrying origin
  //    provenance — first.
  //  * The cap existed to bound the size of the ONE row that held every version's code.
  //    With per-version docs there is no such row: adding a version writes one small doc
  //    and rewrites nothing.
  //  * It never actually bound anything. pruneVersions protects the active version's full
  //    parent chain, and every production caller sets parentId to the previous active
  //    version — so the chain covered 100% of history and the cap never fired. This test
  //    only ever saw it fire because it omits parentId, a shape no caller uses.
  //
  // The IndexedDB driver still prunes: there the whole record IS a single row, and privacy
  // mode has no per-doc granularity to exploit.
  it('keeps version history append-only and uncapped (each version is its own doc)', async () => {
    for (let i = 1; i <= 60; i++) {
      tick()
      await addVersion('w-cap', { prompt: `p${i}`, code: `c${i}` })
    }
    const rec = await getWidgetRecord('w-cap')
    expect(rec!.versions).toHaveLength(60)
    expect(rec!.versions[0]!.prompt).toBe('p1') // the genesis version survives
    expect(rec!.versions[59]!.prompt).toBe('p60')
    expect(rec!.activeVersionId).toBe(rec!.versions[59]!.id)
    // Adding a version must not rewrite the others: only the new version's doc and the
    // (tiny) head are queued. This is the write-amplification fix — a 60-version widget
    // used to re-upload all 60 code bodies on every single change.
    __resetOutbox()
    tick()
    await addVersion('w-cap', { prompt: 'p61', code: 'c61' })
    expect(pendingWrites()).toBe(2)
  })

  it('a version is stored as its own doc, so concurrent appends both survive', async () => {
    // Two writers (this device and, say, the server build sweep) append different versions.
    // Under the old whole-record write the second flush erased the first; per-version docs
    // touch different doc_ids, so there is nothing to conflict over.
    const a = await addVersion('w-concurrent', { prompt: 'from device A', code: 'A' })
    tick()
    const b = await addVersion('w-concurrent', { prompt: 'from device B', code: 'B' })

    const rec = await getWidgetRecord('w-concurrent')
    expect(rec!.versions.map((v) => v.id)).toEqual([a.id, b.id])
    expect(hasPendingWrite('widget-version', `w-concurrent:${a.id}`)).toBe(true)
    expect(hasPendingWrite('widget-version', `w-concurrent:${b.id}`)).toBe(true)
  })

  it('createWidgetRecord prunes past the cap but protects the active parent chain', async () => {
    // 60 versions; the ACTIVE one is old (v1) and chains to v0 — both must survive
    // pruning even though they fall outside the newest-50 window.
    const versions: WidgetVersion[] = []
    for (let i = 0; i < 60; i++) {
      versions.push({
        id: `v${i}`,
        prompt: `p${i}`,
        code: `c${i}`,
        createdAt: BASE_MS + i,
        ...(i === 1 ? { parentId: 'v0' } : {})
      })
    }
    await createWidgetRecord('w-chain', versions, 'v1')

    const rec = await getWidgetRecord('w-chain')
    // newest 50 (p10..p59) + the active chain (p1 -> p0).
    expect(rec!.versions).toHaveLength(52)
    const active = rec!.versions.find((v) => v.id === rec!.activeVersionId)!
    expect(active.prompt).toBe('p1')
    const parent = rec!.versions.find((v) => v.id === active.parentId)
    expect(parent?.prompt).toBe('p0')
    // Unprotected middle history is gone; ids were remapped (log keying).
    expect(rec!.versions.some((v) => v.prompt === 'p5')).toBe(false)
    expect(rec!.versions.some((v) => v.id === 'v1')).toBe(false)
  })

  it('setWidgetChat preserves versions, upserts chat-only records, and trims the thread', async () => {
    const v = await addVersion('w-chat', { prompt: 'p', code: 'c' })
    const chat: WidgetChatMessage[] = [{ id: 'm1', role: 'user', content: 'hello' }]
    await setWidgetChat('w-chat', chat)

    let rec = await getWidgetRecord('w-chat')
    expect(rec!.versions).toHaveLength(1)
    expect(rec!.activeVersionId).toBe(v.id)
    expect(rec!.chat).toEqual(chat)

    // …and the next version write carries the chat forward.
    tick()
    await addVersion('w-chat', { prompt: 'p2', code: 'c2' })
    expect((await getWidgetRecord('w-chat'))!.chat).toEqual(chat)

    // Chat before the first build: a chat-only record materializes.
    await setWidgetChat('w-fresh', chat)
    expect(await getWidgetRecord('w-fresh')).toEqual({
      widgetId: 'w-fresh',
      versions: [],
      activeVersionId: null,
      chat
    })

    // The thread is capped to the most recent MAX_CHAT_MESSAGES turns.
    const long: WidgetChatMessage[] = Array.from({ length: MAX_CHAT_MESSAGES + 5 }, (_, i) => ({
      id: `m${i}`,
      role: 'user',
      content: `t${i}`
    }))
    await setWidgetChat('w-chat', long)
    rec = await getWidgetRecord('w-chat')
    expect(rec!.chat).toHaveLength(MAX_CHAT_MESSAGES)
    expect(rec!.chat![0]!.content).toBe('t5')
    expect(rec!.versions).toHaveLength(2) // still untouched by chat writes
  })
})

// ---------------------------------------------------------------------------------
// Delete cascade + recycle round-trip
// ---------------------------------------------------------------------------------

describe('delete cascade and recycle (cloud dispatch)', () => {
  it('deleteWidgetRecord tombstones record + state + thumbnail + links on BOTH endpoints', async () => {
    await addVersion('w1', { prompt: 'p', code: 'c' })
    await setWidgetState('w1', { a: 1 })
    await saveThumbnail('w1', 'data:image/png;base64,AAA')
    const asSource = await addLink({ sourceWidgetId: 'w1', targetWidgetId: 'w2' })
    const asTarget = await addLink({ sourceWidgetId: 'w3', targetWidgetId: 'w1' })
    const unrelated = await addLink({ sourceWidgetId: 'w3', targetWidgetId: 'w4' })

    await deleteWidgetRecord('w1')

    expect(await getWidgetRecord('w1')).toBeUndefined()
    expect(await getWidgetState('w1')).toEqual({})
    expect(await getThumbnail('w1')).toBeUndefined()
    expect(await getLinksForWidget('w1')).toEqual([])
    // Only the link not touching w1 survives.
    expect((await getAllLinks()).map((l) => l.id)).toEqual([unrelated.id])

    // Every cascade member is queued together — they flush as ONE upsert batch,
    // preserving the single-IDB-transaction atomicity of the local driver.
    const queued: [DocCollection, string][] = [
      ['widget', 'w1'],
      ['state', 'w1'],
      ['thumbnail', 'w1'],
      ['link', asSource.id],
      ['link', asTarget.id]
    ]
    for (const [collection, id] of queued) expect(hasPendingWrite(collection, id)).toBe(true)
  })

  it('snapshotWidgetForRecycle + restoreWidgetFromRecycle round-trips record, state and links', async () => {
    const v = await addVersion('w1', { prompt: 'p', code: 'the-code' })
    await setWidgetState('w1', { count: 3 })
    const task = { widgetId: 'w1', key: 'todo:keep', value: { text: 'My task', done: false }, updatedAt: 123 }
    await putWidgetDataItem(task)
    const link = await addLink({ sourceWidgetId: 'w1', targetWidgetId: 'w2', title: 'wire' })

    const snap = await snapshotWidgetForRecycle('w1')
    expect(snap).not.toBeNull()
    expect(snap!.record.versions).toHaveLength(1)
    expect(snap!.state).toEqual({ count: 3 })
    expect(snap!.data).toEqual([task])
    expect(snap!.links).toHaveLength(1)

    await deleteWidgetRecord('w1')
    expect(await getWidgetRecord('w1')).toBeUndefined()
    expect(await getLinksForWidget('w1')).toEqual([])

    await restoreWidgetFromRecycle(snap!)
    const rec = await getWidgetRecord('w1')
    expect(rec!.activeVersionId).toBe(v.id)
    expect(rec!.versions[0]!.code).toBe('the-code')
    expect(await getWidgetState('w1')).toEqual({ count: 3 })
    expect(await listWidgetData('w1')).toEqual([task])
    expect((await getLinksForWidget('w1')).map((l) => l.id)).toEqual([link.id])

    // A widget with no record has nothing to snapshot.
    expect(await snapshotWidgetForRecycle('w-none')).toBeNull()
  })

  it.each(['account', 'storage'] as const)('stops a recycle restore between private item writes after an A → B → A %s change', async (kind) => {
    await addVersion('w-guarded', { prompt: 'p', code: 'the-code' })
    const snap = (await snapshotWidgetForRecycle('w-guarded'))!
    snap.data = [
      { widgetId: 'w-guarded', key: 'first', value: 'written before transition', updatedAt: 1 },
      { widgetId: 'w-guarded', key: 'secret', value: 'must not cross accounts', updatedAt: 2 }
    ]
    snap.links = [{ id: 'guarded-link', sourceWidgetId: 'w-guarded', targetWidgetId: 'w-other' }]
    const restore = restoreWidgetFromRecycle(snap)
    const rejected = expect(restore).rejects.toThrow('account or storage mode changed')
    // The first async item write has run synchronously; its await is the point
    // where an auth event can invalidate the remaining restore operation.
    if (kind === 'account') {
      const original = user.value
      user.value = { sub: 'other-account' }
      user.value = original
    } else {
      setStorageMode('local')
      setStorageMode('cloud')
    }
    await rejected
    expect((await listWidgetData('w-guarded')).map(item => item.key)).toEqual(['first'])
    expect(await getLinksForWidget('w-guarded')).toEqual([])
  })
})

// ---------------------------------------------------------------------------------
// Library + group library
// ---------------------------------------------------------------------------------

describe('library and group library (cloud dispatch)', () => {
  it('save / rename / delete a library entry (delete also drops its thumbnail)', async () => {
    const a = await saveToLibrary({ title: 'Alpha', versions: [], activeVersionId: null })
    tick()
    const b = await saveToLibrary({ title: 'Beta', versions: [], activeVersionId: null })
    expect((await getLibrary()).map((e) => e.title)).toEqual(['Beta', 'Alpha'])

    tick()
    await renameLibraryEntry(a.id, 'Alpha 2')
    // Rename bumps updatedAt, so the renamed entry sorts first.
    expect((await getLibrary()).map((e) => e.title)).toEqual(['Alpha 2', 'Beta'])

    await saveThumbnail(a.id, 'data:,thumb')
    await deleteLibraryEntry(a.id)
    expect((await getLibrary()).map((e) => e.id)).toEqual([b.id])
    expect(await getThumbnail(a.id)).toBeUndefined()

    // Renaming a missing entry never materializes one.
    await renameLibraryEntry('l-ghost', 'nope')
    expect((await getLibrary()).map((e) => e.id)).toEqual([b.id])
  })

  it('save / rename / delete a group entry', async () => {
    const g1 = await saveGroupToLibrary({ title: 'Grid', layout: 'mosaic', members: [] })
    tick()
    const g2 = await saveGroupToLibrary({ title: 'Tabs', layout: 'tabs', members: [] })
    expect((await getGroupLibrary()).map((e) => e.title)).toEqual(['Tabs', 'Grid'])

    tick()
    await renameGroupLibraryEntry(g1.id, 'Grid 2')
    const groups = await getGroupLibrary()
    expect(groups[0]!.title).toBe('Grid 2')
    expect(groups[0]!.layout).toBe('mosaic')

    await deleteGroupLibraryEntry(g1.id)
    expect((await getGroupLibrary()).map((e) => e.id)).toEqual([g2.id])
  })
})

// ---------------------------------------------------------------------------------
// Clone-on-read / clone-on-write
// ---------------------------------------------------------------------------------

describe('cache isolation (cloud dispatch)', () => {
  it('mutating a returned record does not change what the next get returns', async () => {
    await addVersion('w1', { prompt: 'p', code: 'original' })
    const rec = await getWidgetRecord('w1')
    rec!.versions[0]!.code = 'MUTATED'
    rec!.activeVersionId = null

    const again = await getWidgetRecord('w1')
    expect(again!.versions[0]!.code).toBe('original')
    expect(again!.activeVersionId).not.toBeNull()

    const active = await getActiveVersion('w1')
    active!.code = 'MUTATED TOO'
    expect((await getActiveVersion('w1'))!.code).toBe('original')
  })

  it('neither the write input nor the read result aliases the cached state object', async () => {
    const input = { n: 1 }
    await setWidgetState('w1', input)
    input.n = 99 // caller keeps mutating its own object after the write
    expect(await getWidgetState('w1')).toEqual({ n: 1 })

    const read = await getWidgetState('w1')
    read.n = 42
    expect(await getWidgetState('w1')).toEqual({ n: 1 })
  })
})

// ---------------------------------------------------------------------------------
// Usage events
// ---------------------------------------------------------------------------------

describe('usage events (cloud dispatch)', () => {
  it('caps the label at write time', async () => {
    const event = await addUsageEvent(usageInput('x'.repeat(250)))
    expect(event.label).toHaveLength(201) // 200 chars + ellipsis
    expect(event.label.endsWith('…')).toBe(true)
    expect((await getUsageEvents())[0]!.label).toBe(event.label)
  })

  it('reads newest-first with an optional limit', async () => {
    await addUsageEvent(usageInput('one'))
    tick()
    await addUsageEvent(usageInput('two'))
    tick()
    await addUsageEvent(usageInput('three'))

    expect((await getUsageEvents()).map((e) => e.label)).toEqual(['three', 'two', 'one'])
    expect((await getUsageEvents(2)).map((e) => e.label)).toEqual(['three', 'two'])
  })

  it('caps reads at 2000 without pruning at write time, and clears on demand', async () => {
    for (let i = 0; i < 2005; i++) {
      tick()
      await addUsageEvent(usageInput(`e${i}`))
    }
    // Deliberate cloud-driver difference: no tombstone churn at write time…
    expect(cacheGetAll('usage')).toHaveLength(2005)
    // …the READ path caps instead: newest 2000, oldest five excluded.
    const events = await getUsageEvents()
    expect(events).toHaveLength(2000)
    expect(events[0]!.label).toBe('e2004')
    expect(events[1999]!.label).toBe('e5')

    await clearUsageEvents()
    expect(await getUsageEvents()).toEqual([])
  })
})

// ---------------------------------------------------------------------------------
// Platform notices
// ---------------------------------------------------------------------------------

const noticeInput = (over: Partial<NoticeInput> = {}): NoticeInput => ({
  level: 'info',
  kind: 'system',
  source: 'app',
  title: 'Something happened',
  ...over
})

describe('platform notices (cloud dispatch)', () => {
  it('writes one doc per notice into the notice collection', async () => {
    const event = await addNoticeEvent(noticeInput({
      level: 'success',
      kind: 'achievement',
      source: 'reputation',
      title: 'Badge unlocked',
      meta: { badge: 'architect', tier: 2 }
    }))
    expect(hasPendingWrite('notice' as DocCollection, event.id)).toBe(true)
    expect(cacheGetAll('notice')).toHaveLength(1)
    expect((await getNoticeEvents())[0]).toMatchObject({
      kind: 'achievement',
      source: 'reputation',
      meta: { badge: 'architect', tier: 2 }
    })
  })

  it('reads newest-first with an optional limit', async () => {
    await addNoticeEvent(noticeInput({ title: 'one' }))
    tick()
    await addNoticeEvent(noticeInput({ title: 'two' }))
    tick()
    await addNoticeEvent(noticeInput({ title: 'three' }))

    expect((await getNoticeEvents()).map((e) => e.title)).toEqual(['three', 'two', 'one'])
    expect((await getNoticeEvents(2)).map((e) => e.title)).toEqual(['three', 'two'])
  })

  it('prunes oldest-first at the cap — unlike usage, notices ARE capped on write', async () => {
    for (let i = 0; i < MAX_NOTICE_EVENTS + 3; i++) {
      tick()
      await addNoticeEvent(noticeInput({ title: `n${i}` }))
    }
    // Tombstones removed the overflow from the cache, so the row count is bounded.
    expect(cacheGetAll('notice')).toHaveLength(MAX_NOTICE_EVENTS)
    const events = await getNoticeEvents()
    expect(events[0]!.title).toBe(`n${MAX_NOTICE_EVENTS + 2}`)
    expect(events.at(-1)!.title).toBe('n3')

    await clearNoticeEvents()
    expect(await getNoticeEvents()).toEqual([])
  })

  it('clones reads, so a caller cannot mutate the cache behind the outbox', async () => {
    await addNoticeEvent(noticeInput({ title: 'original' }))
    const first = (await getNoticeEvents())[0]!
    first.title = 'tampered'
    expect((await getNoticeEvents())[0]!.title).toBe('original')
  })
})

// ---------------------------------------------------------------------------------
// importWidgetDb — replace semantics
// ---------------------------------------------------------------------------------

describe('importWidgetDb (cloud dispatch)', () => {
  it('tombstones every doc the dump lacks and upserts everything it has', async () => {
    await addVersion('w1', { prompt: 'p1', code: 'c1' })
    await addVersion('w2', { prompt: 'p2', code: 'c2' })
    const keep = await getWidgetRecord('w2')
    await saveToLibrary({ title: 'Old', versions: [], activeVersionId: null })
    const link = await addLink({ sourceWidgetId: 'w1', targetWidgetId: 'w2' })
    await setWidgetState('w1', { a: 1 })
    await saveThumbnail('w1', 'data:,t')
    await saveGroupToLibrary({ title: 'G', layout: 'group', members: [] })
    await addUsageEvent(usageInput('old usage'))

    const attachment = await addAttachment({ widgetId: 'w1', kind: 'bot', targetId: 'bot-1', label: 'Price Alert' })

    await importWidgetDb({
      widgets: [keep!],
      library: [{ id: 'l-new', title: 'New', versions: [], activeVersionId: null, createdAt: now, updatedAt: now }],
      links: [],
      state: [],
      groups: [],
      usage: [],
      thumbnails: []
    })

    // Docs absent from the dump are gone (tombstoned, not just missing).
    expect(await getWidgetRecord('w1')).toBeUndefined()
    expect(hasPendingWrite('widget', 'w1')).toBe(true)
    expect(await getAllLinks()).toEqual([])
    expect(hasPendingWrite('link', link.id)).toBe(true)
    // Attachments were left out of import entirely, so restoring a backup kept the
    // account's old widget↔bot/agent wiring alongside the restored widgets.
    expect(await getAllAttachments()).toEqual([])
    expect(hasPendingWrite('attachment', attachment.id)).toBe(true)
    expect(await getWidgetState('w1')).toEqual({})
    expect(await getThumbnail('w1')).toBeUndefined()
    expect(await getGroupLibrary()).toEqual([])
    expect(await getUsageEvents()).toEqual([])

    // Docs the dump carries survive / appear.
    expect((await getWidgetRecord('w2'))!.versions[0]!.code).toBe('c2')
    expect((await getLibrary()).map((e) => e.id)).toEqual(['l-new'])
  })

  // A widget's Link and its Attachments are what make it REACT to anything. A bundle
  // that carries the widget but not its wiring restores a widget that has gone inert.
  it('round-trips attachments through export -> import', async () => {
    await addVersion('w1', { prompt: 'p1', code: 'c1' })
    const attachment = await addAttachment({ widgetId: 'w1', kind: 'agent', targetId: 'a-1', label: 'Research' })

    const dump = await exportWidgetDb()
    expect(dump.attachments).toEqual([attachment])

    await importWidgetDb({ ...dump, attachments: [] })
    expect(await getAllAttachments()).toEqual([])

    await importWidgetDb(dump)
    expect(await getAllAttachments()).toEqual([attachment])
  })
})

// ---------------------------------------------------------------------------------
// Signed-out guard
// ---------------------------------------------------------------------------------

describe('signed-out guard', () => {
  it('writes no-op quietly without a session uid (logout race must not throw)', async () => {
    user.value = null
    const version = await addVersion('w-anon', { prompt: 'p', code: 'c' })
    expect(version).toBeDefined() // the call itself still resolves
    expect(await getWidgetRecord('w-anon')).toBeUndefined() // …but nothing landed
    expect(pendingWrites()).toBe(0)
  })
})

// ---------------------------------------------------------------------------------
// Vue reactive inputs
// ---------------------------------------------------------------------------------

describe('reactive-proxy inputs (cloud dispatch)', () => {
  // Regression: cloudDb's clone() was bare structuredClone, which throws
  // DataCloneError on ANY Proxy — and callers hand this driver Vue REACTIVE objects
  // (library entries live in useState, deployGroup passes reactive members,
  // ctx.state is reactive). Deploying a widget from the library crashed in cloud
  // mode while working in local mode. clone() must snapshot proxies instead.
  it('createWidgetRecord accepts a reactive versions array (library deploy)', async () => {
    const versions = reactive([
      { id: 'v1', prompt: 'p', code: '// deployed', createdAt: 1 }
    ]) as unknown as WidgetVersion[]

    await expect(createWidgetRecord('w-deploy', versions, 'v1')).resolves.toBeUndefined()

    const rec = await getWidgetRecord('w-deploy')
    expect(rec?.versions).toHaveLength(1)
    expect(rec?.versions[0]?.code).toBe('// deployed')
    expect(rec?.activeVersionId).toBe(rec?.versions[0]?.id) // ids are remapped on deploy
    expect(hasPendingWrite('widget', 'w-deploy')).toBe(true)
  })

  it('setWidgetState / setWidgetChat / saveToLibrary accept reactive payloads', async () => {
    await setWidgetState('w-r', reactive({ ticker: 'EURUSD', depth: [1, 2, 3] }))
    expect(await getWidgetState('w-r')).toEqual({ ticker: 'EURUSD', depth: [1, 2, 3] })

    // A reactive thread must be snapshotted AND run through the shared whitelist
    // (~/widgets/db/plainChat) — the same one the IndexedDB driver applies. Unknown
    // keys like `time` are dropped, so a durable thread means the same thing on both
    // backends; this path used to store whatever it was handed.
    const chat = reactive([
      { id: 'm1', role: 'user', content: 'hi', time: 1 }
    ]) as unknown as WidgetChatMessage[]
    await setWidgetChat('w-r', chat)
    expect((await getWidgetRecord('w-r'))?.chat).toEqual([{ id: 'm1', role: 'user', content: 'hi' }])

    // An id-less message is not a message: it cannot be patched, linked to a version,
    // or reconciled across devices. Both drivers drop it rather than persist junk. (The
    // head is still materialised, so the widget exists — it just has no thread.)
    await setWidgetChat('w-noid', reactive([{ role: 'user', content: 'no id' }]) as unknown as WidgetChatMessage[])
    const noid = await getWidgetRecord('w-noid')
    expect(noid).toBeTruthy()
    expect(noid?.chat).toBeUndefined()

    const entry = await saveToLibrary({
      title: 'Saved',
      versions: reactive([{ id: 'v1', prompt: 'p', code: 'c', createdAt: 1 }]) as unknown as WidgetVersion[],
      activeVersionId: 'v1'
    })
    expect((await getLibrary()).map((e) => e.id)).toEqual([entry.id])
  })
})

// ---------------------------------------------------------------------------------
// Chat merge vs replace — the cross-device conversation invariants
// ---------------------------------------------------------------------------------

describe('setWidgetChat merge/replace semantics', () => {
  const m = (id: string, content: string): WidgetChatMessage => ({ id, role: 'user', content })

  it('an ordinary persist MERGES: a turn another device appended survives a stale local thread', async () => {
    await setWidgetChat('w-merge', [m('a', 'first'), m('b', 'second')])
    // A remote turn replicated into the cache while this tab's in-memory copy was
    // stale (reconcile blocked behind a local mid-generation persist).
    cacheSet('widget-chat', 'w-merge:remote', {
      widgetId: 'w-merge',
      seq: 2,
      message: m('remote', 'from the phone')
    })

    // The stale thread never saw 'remote' — persisting it must NOT delete it.
    await setWidgetChat('w-merge', [m('a', 'first'), m('b', 'second'), m('c', 'third-local')])

    const rec = await getWidgetRecord('w-merge')
    // 'remote' both survives AND keeps its place. A new turn from a stale tab is
    // appended past everything on record rather than taking the position its own
    // (partial) array index suggests: 'remote' was already stored when 'c' was typed,
    // so 'c' came after it. Deriving a position from a view that has not seen half the
    // thread is how a turn ends up spliced into the middle of a conversation it
    // followed — the turn is not lost, but the transcript stops being what happened.
    expect(rec!.chat!.map((x) => x.id)).toEqual(['a', 'b', 'remote', 'c'])
  })

  it('replace PRUNES: reset/edit/retry flows still delete what they dropped', async () => {
    await setWidgetChat('w-merge2', [m('a', 'first'), m('b', 'second')])
    cacheSet('widget-chat', 'w-merge2:remote', {
      widgetId: 'w-merge2',
      seq: 2,
      message: m('remote', 'from the phone')
    })

    await setWidgetChat('w-merge2', [m('a', 'first')], { replace: true })

    const rec = await getWidgetRecord('w-merge2')
    expect(rec!.chat!.map((x) => x.id)).toEqual(['a'])
  })

  it('seq ties assemble in the same order on every device (doc-id tiebreak)', async () => {
    // Two devices appended concurrently: both computed seq 1. Insertion order here is
    // deliberately the REVERSE of the id order the tiebreak must produce.
    cacheSet('widget-chat', 'w-ties:zz', { widgetId: 'w-ties', seq: 1, message: m('zz', 'device B') })
    cacheSet('widget-chat', 'w-ties:aa', { widgetId: 'w-ties', seq: 1, message: m('aa', 'device A') })
    cacheSet('widget-chat', 'w-ties:base', { widgetId: 'w-ties', seq: 0, message: m('base', 'root') })

    const rec = await getWidgetRecord('w-ties')
    expect(rec!.chat!.map((x) => x.id)).toEqual(['base', 'aa', 'zz'])
  })
})

// Versions and chats come down with the boot again. The remaining deferred
// collections (thumbnails, usage, notices, copilot) must not stall the canvas
// mount path, which only needs the version already in hand.
describe('getActiveVersion during the deferred half of a boot', () => {
  afterEach(() => {
    __resetHydrationGate()
    setDeferredHydrator(async () => {})
  })

  it('answers from the version in hand, without waiting', async () => {
    cacheSet('widget', 'w-split', { widgetId: 'w-split', versions: [], activeVersionId: 'v2' })
    cacheSet('widget-version', 'w-split:v2', {
      widgetId: 'w-split',
      version: { id: 'v2', prompt: 'p2', code: 'live', createdAt: 2 }
    })
    let pulled = false
    armDeferredHydration()
    setDeferredHydrator(async () => { pulled = true })

    const v = await getActiveVersion('w-split')

    expect(v?.code).toBe('live')
    expect(pulled).toBe(false)
  })
})
