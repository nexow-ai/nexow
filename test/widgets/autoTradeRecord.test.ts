// @vitest-environment node
//
// WidgetRecord.autoTrade — the owner's "this widget may trade without asking" — through
// the PUBLIC ~/widgets/db surface on both drivers. Pinned: it survives other head writes,
// a revoke really removes it, and a copy never inherits it (a consent is given to ONE
// widget, behind its own risk warning).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import { __resetDocCache } from '~/sync/cache'
import { __resetOutbox } from '~/sync/outbox'
import { __resetCloudDb } from '~/sync/cloudDb'
import { addVersion, createWidgetRecord, getWidgetRecord, setWidgetAutoTrade, setWidgetMeta, type WidgetVersion } from '~/widgets/db'

const version = (id: string): WidgetVersion => ({ id, prompt: 'p', code: `// ${id}`, createdAt: 1 })

function suite() {
  it('grants, survives other head writes, and revokes', async () => {
    await addVersion('t1', version('v1'))
    await setWidgetAutoTrade('t1', true)
    expect(typeof (await getWidgetRecord('t1'))?.autoTrade?.at).toBe('number')

    await setWidgetMeta('t1', { description: 'd', category: 'c', tags: [] })
    await addVersion('t1', version('v2'))
    expect((await getWidgetRecord('t1'))?.autoTrade).toBeTruthy()

    await setWidgetAutoTrade('t1', false)
    expect((await getWidgetRecord('t1'))?.autoTrade).toBeUndefined()
  })

  it('is not carried onto a copy', async () => {
    await addVersion('t2', version('v1'))
    await setWidgetAutoTrade('t2', true)
    const src = await getWidgetRecord('t2')
    await createWidgetRecord('t2-copy', src!.versions, src!.activeVersionId, src!.meta)
    expect((await getWidgetRecord('t2-copy'))?.autoTrade).toBeUndefined()
  })
}

describe('local driver', () => {
  beforeEach(() => setStorageMode('local'))
  suite()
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
  suite()
})
