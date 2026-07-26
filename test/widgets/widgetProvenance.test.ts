// @vitest-environment node
//
// Storage-level guarantees the widget lifecycle depends on, exercised through the
// PUBLIC module (~/widgets/db) so the isCloudMode() dispatch is part of the test.
// Each case runs against BOTH backends, because the two drivers are hand-mirrored
// implementations of the same contract and have drifted apart before (cloudDb's
// addVersion dropped `meta` while the server's writer preserved it).
//
// What is pinned here:
//  * a record write PRESERVES fields it does not touch (the spread rule) — the
//    prerequisite for any attribution/provenance field surviving a build;
//  * a copy carries `meta` (it describes the code) but NEVER `chat` (the thread
//    belongs to the widget it was typed into);
//  * `retryable` survives a persist round-trip (it is the UI's only Retry signal)
//    while the in-flight transients do not;
//  * a chat-only record materialises, so a conversation is durable before the
//    widget's first build exists.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import { __resetDocCache } from '~/sync/cache'
import { __resetOutbox } from '~/sync/outbox'
import { __resetCloudDb } from '~/sync/cloudDb'
import {
  addVersion,
  createWidgetRecord,
  getWidgetRecord,
  isDraftEntry,
  saveToLibrary,
  setWidgetChat,
  setWidgetMeta,
  type WidgetChatMessage
} from '~/widgets/db'

let n = 0
const wid = () => `w-${Date.now()}-${n++}`

// enqueueDoc no-ops without a uid, so the cloud driver needs a stubbed session user.
// Nothing ever flushes: syncClient() is null and fake timers hold the debounce tiers.
const user = ref<{ sub: string } | null>(null)

/** Run a case against both storage backends so the two drivers cannot drift. */
function eachBackend(name: string, body: () => Promise<void>) {
  describe.each(['local', 'cloud'] as const)('[%s]', (mode) => {
    beforeEach(() => {
      // Fake timers ONLY for cloud: they hold the outbox debounce tiers so nothing
      // tries to flush. In local mode they would deadlock fake-indexeddb, whose
      // request queue is driven by real timers/microtasks.
      if (mode === 'cloud') vi.useFakeTimers()
      __resetDocCache()
      __resetOutbox()
      __resetCloudDb()
      user.value = { sub: 'provenance-test-user' }
      setSyncSession(null as unknown as SupabaseClient, user)
      setStorageMode(mode)
    })
    afterEach(() => {
      setStorageMode('local')
      __resetDocCache()
      __resetOutbox()
      __resetCloudDb()
      if (mode === 'cloud') vi.useRealTimers()
    })
    it(name, body)
  })
}

eachBackend('addVersion preserves meta (and every other untouched field)', async () => {
  const id = wid()
  await setWidgetMeta(id, { description: 'A BTC chart', category: 'markets', tags: ['btc'] })
  await addVersion(id, { prompt: 'btc chart', code: 'export function render(){}' })

  const rec = await getWidgetRecord(id)
  expect(rec?.versions).toHaveLength(1)
  // The regression this guards: rebuilding the record from an explicit field list
  // wiped meta on every build, and would silently wipe any provenance field too.
  expect(rec?.meta).toEqual({ description: 'A BTC chart', category: 'markets', tags: ['btc'] })
})

eachBackend('addVersion preserves the conversation across a build', async () => {
  const id = wid()
  await setWidgetChat(id, [{ id: 'm1', role: 'user', content: 'btc chart' }])
  await addVersion(id, { prompt: 'btc chart', code: 'CODE' })

  const rec = await getWidgetRecord(id)
  expect(rec?.chat?.map((m) => m.content)).toEqual(['btc chart'])
  expect(rec?.activeVersionId).toBe(rec?.versions[0]?.id)
})

eachBackend('a chat-only record materialises before any version exists', async () => {
  const id = wid()
  await setWidgetChat(id, [{ id: 'm1', role: 'user', content: 'first input' }])

  const rec = await getWidgetRecord(id)
  expect(rec).toBeTruthy()
  expect(rec?.versions).toEqual([])
  expect(rec?.activeVersionId).toBeNull()
  expect(rec?.chat?.[0]?.content).toBe('first input')
})

eachBackend('persisting a thread keeps `retryable` but drops in-flight transients', async () => {
  const id = wid()
  const thread = [
    { id: 'm1', role: 'user', content: 'build it' },
    {
      id: 'm2',
      role: 'assistant',
      content: 'network died',
      error: true,
      // Durable: the UI keys its Retry affordance on this, so a reload must keep it.
      retryable: true,
      // Transients: meaningless once the turn is over.
      pending: false,
      pendingSince: 123
    }
  ] as unknown as WidgetChatMessage[]

  await setWidgetChat(id, thread)

  const stored = (await getWidgetRecord(id))?.chat
  expect(stored?.[1]).toMatchObject({ error: true, retryable: true })
  expect(stored?.[1]).not.toHaveProperty('pending')
  expect(stored?.[1]).not.toHaveProperty('pendingSince')
})

eachBackend('createWidgetRecord carries meta but never the source conversation', async () => {
  const source = wid()
  const copy = wid()
  await setWidgetMeta(source, { description: 'orig', category: 'markets', tags: [] })
  await setWidgetChat(source, [{ id: 'm1', role: 'user', content: 'private thinking' }])
  const v = await addVersion(source, { prompt: 'p', code: 'CODE' })

  const src = await getWidgetRecord(source)
  await createWidgetRecord(copy, src!.versions, src!.activeVersionId, src!.meta)

  const rec = await getWidgetRecord(copy)
  expect(rec?.meta).toEqual({ description: 'orig', category: 'markets', tags: [] })
  // The thread belongs to the widget it was typed into — a copy must not inherit it.
  expect(rec?.chat).toBeUndefined()
  // Version ids are re-minted so the copy's version-keyed logs never collide.
  expect(rec?.versions[0]?.id).not.toBe(v.id)
  expect(rec?.versions[0]?.code).toBe('CODE')
})

describe('isDraftEntry', () => {
  it('is a conversation with no build yet', () => {
    const chat = [{ id: 'm', role: 'user', content: 'hi' }] as WidgetChatMessage[]
    expect(isDraftEntry({ versions: [], chat })).toBe(true)
    expect(isDraftEntry({ versions: [], chat: [] })).toBe(false)
    expect(isDraftEntry({ versions: [], chat: undefined })).toBe(false)
    expect(isDraftEntry({ versions: [{ id: 'v', prompt: '', code: 'C', createdAt: 0 }], chat })).toBe(false)
  })
})

eachBackend('saveToLibrary archives a draft conversation', async () => {
  const entry = await saveToLibrary({
    title: 'Untitled',
    versions: [],
    activeVersionId: null,
    chat: [{ id: 'm1', role: 'user', content: 'a BTC chart please' }] as WidgetChatMessage[]
  })

  expect(entry.chat?.[0]?.content).toBe('a BTC chart please')
  expect(isDraftEntry(entry)).toBe(true)
})
