// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { effectScope, ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { beginWidgetDataOperation, widgetDataScopeKey } from '~/widgets/db/operationScope'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'

const account = ref<{ sub: string } | null>({ sub: 'owner-a' })
const client = {} as SupabaseClient
setSyncSession(client, account)
afterEach(() => { account.value = { sub: 'owner-a' }; setStorageMode('local') })

describe('private widget operation scope', () => {
  it('keeps stable same-account operations valid', () => {
    const operation = beginWidgetDataOperation()
    expect(widgetDataScopeKey()).toContain('owner-a')
    expect(() => operation.assert()).not.toThrow()
    operation.dispose()
  })
  it('invalidates a delayed operation after A → B → A', () => {
    const operation = beginWidgetDataOperation()
    account.value = { sub: 'owner-b' }
    account.value = { sub: 'owner-a' }
    expect(() => operation.assert()).toThrow('account or storage mode changed')
    operation.dispose()
  })
  it('invalidates a delayed operation when the storage mode switches away and back', () => {
    setStorageMode('local')
    const operation = beginWidgetDataOperation()
    setStorageMode('cloud')
    setStorageMode('local')
    expect(() => operation.assert()).toThrow('account or storage mode changed')
    operation.dispose()
  })
  it('keeps the guard alive after the closing component scope has stopped', () => {
    const component = effectScope()
    const operation = component.run(() => beginWidgetDataOperation())!
    component.stop()
    account.value = { sub: 'owner-b' }
    account.value = { sub: 'owner-a' }
    expect(() => operation.assert()).toThrow('account or storage mode changed')
    operation.dispose()
  })
})
