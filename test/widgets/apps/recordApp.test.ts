// @vitest-environment node
//
// WidgetRecord.app — the per-copy deployment pointer — through the PUBLIC ~/widgets/db
// surface on both the IndexedDB and the cloud driver, so the dispatch is under test too.
// Pinned: the field survives every other head write (spread, never listed), is dropped by
// a copy (createWidgetRecord), is not archived, and a malformed value reads as "no state".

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
  saveToLibrary,
  setWidgetApp,
  setWidgetMeta,
  type WidgetVersion
} from '~/widgets/db'
import { normalizeWidgetAppState } from '~/widgets/apps/record'

const version = (id: string): WidgetVersion => ({ id, prompt: 'p', code: `// ${id}`, createdAt: 1 })

function suite(label: string) {
  describe(`setWidgetApp (${label})`, () => {
    it('writes, survives other head writes, and clears with null', async () => {
      await addVersion('w1', version('v1'))
      await setWidgetApp('w1', { target: 'own', deploymentId: 'd1', status: { state: 'live', versionId: 'v1', at: 5 } })
      let rec = await getWidgetRecord('w1')
      expect(rec?.app).toEqual({ target: 'own', deploymentId: 'd1', status: { state: 'live', versionId: 'v1', at: 5 } })

      // A later head write and a later version must not drop it (spread, never listed).
      await setWidgetMeta('w1', { description: 'd', category: 'c', tags: [] })
      await addVersion('w1', version('v2'))
      rec = await getWidgetRecord('w1')
      expect(rec?.app?.deploymentId).toBe('d1')
      expect(rec?.versions).toHaveLength(2)

      await setWidgetApp('w1', null)
      rec = await getWidgetRecord('w1')
      expect(rec?.app).toBeUndefined()
    })

    it('is not carried onto a copy nor into a library entry', async () => {
      await addVersion('w2', version('v1'))
      await setWidgetApp('w2', { target: 'own', deploymentId: 'd2' })
      const src = await getWidgetRecord('w2')
      await createWidgetRecord('w2-copy', src!.versions, src!.activeVersionId, src!.meta)
      const copy = await getWidgetRecord('w2-copy')
      expect(copy?.app).toBeUndefined()
      const entry = await saveToLibrary({ title: 't', versions: src!.versions, activeVersionId: src!.activeVersionId })
      expect((entry as unknown as { app?: unknown }).app).toBeUndefined()
    })

    it('normalises a malformed value to nothing', async () => {
      await addVersion('w3', version('v1'))
      await setWidgetApp('w3', 'nonsense' as never)
      expect((await getWidgetRecord('w3'))?.app).toBeUndefined()
    })
  })
}

describe('local driver', () => {
  beforeEach(() => setStorageMode('local'))
  suite('IndexedDB')
})

describe('cloud driver', () => {
  const user = ref<{ sub?: string } | null>(null)
  beforeEach(() => {
    vi.useFakeTimers()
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
  suite('cloud')
})

describe('normalizeWidgetAppState', () => {
  it('defaults the target, keeps deploymentId only for own, bounds the error', () => {
    expect(normalizeWidgetAppState({})).toEqual({ target: 'canonical' })
    expect(normalizeWidgetAppState({ target: 'canonical', deploymentId: 'x' })).toEqual({ target: 'canonical' })
    expect(normalizeWidgetAppState({ target: 'own', deploymentId: 'x' })).toEqual({ target: 'own', deploymentId: 'x' })
    const n = normalizeWidgetAppState({ target: 'own', status: { state: 'error', error: 'e'.repeat(600) } })
    expect(n?.status?.error).toHaveLength(500)
    expect(typeof n?.status?.at).toBe('number')
    expect(normalizeWidgetAppState({ status: { state: 'bogus' } })).toEqual({ target: 'canonical' })
    expect(normalizeWidgetAppState(null)).toBeNull()
    expect(normalizeWidgetAppState([])).toBeNull()
  })
})
