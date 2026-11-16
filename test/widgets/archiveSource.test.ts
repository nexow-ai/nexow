// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setSyncSession } from '~/sync/session'
import { setStorageMode } from '~/sync/mode'
import { hasOwnedArchiveSource } from '~/widgets/db/archiveSource'

const reads = vi.hoisted(() => ({ local: vi.fn() }))
vi.mock('~/widgets/db', () => ({ getWidgetRecord: reads.local }))
const account = ref<{ sub: string } | null>({ sub: 'owner-a' })
const session = vi.fn()
const response = vi.fn()
const query = { select: vi.fn(), eq: vi.fn(), maybeSingle: response }
const client = { auth: { getSession: session }, from: vi.fn(() => query) }
beforeEach(() => {
  account.value = { sub: 'owner-a' }
  setSyncSession(client as unknown as SupabaseClient, account)
  setStorageMode('cloud')
  query.select.mockReturnValue(query)
  query.eq.mockReturnValue(query)
  response.mockReset().mockResolvedValue({ data: { data: { widgetId: 'source' }, deleted: false }, error: null })
  session.mockReset().mockResolvedValue({ data: { session: { user: { id: 'owner-a' }, access_token: 'verified' } }, error: null })
  client.from.mockClear()
  reads.local.mockReset()
})
afterEach(() => setStorageMode('local'))

describe('owned archive source verification', () => {
  it('checks the authoritative owner head instead of treating a missing cache record as deletion', async () => {
    expect(await hasOwnedArchiveSource('source')).toBe(true)
    expect(client.from).toHaveBeenCalledWith('user_docs')
    expect(query.eq).toHaveBeenCalledWith('user_id', 'owner-a')
    expect(reads.local).not.toHaveBeenCalled()
    response.mockResolvedValueOnce({ data: null, error: null })
    expect(await hasOwnedArchiveSource('source')).toBe(false)
  })

  it('does not authorize a recovery copy after an unreadable or unauthorized source read', async () => {
    response.mockResolvedValueOnce({ data: null, error: { message: 'offline' } })
    await expect(hasOwnedArchiveSource('source')).rejects.toThrow('could not be checked')
    session.mockResolvedValueOnce({ data: { session: { user: { id: 'owner-b' } } }, error: null })
    await expect(hasOwnedArchiveSource('source')).rejects.toThrow('Sign in')
  })

  it('rejects a late original-head read across A → B → A', async () => {
    let finish!: (value: { data: null; error: null }) => void
    response.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const existing = hasOwnedArchiveSource('source')
    const rejected = expect(existing).rejects.toThrow('account or storage mode changed')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    account.value = { sub: 'owner-b' }
    account.value = { sub: 'owner-a' }
    finish({ data: null, error: null })
    await rejected
  })

  it('uses the device database for local mode', async () => {
    setStorageMode('local')
    reads.local.mockResolvedValueOnce({ widgetId: 'source' }).mockResolvedValueOnce(undefined)
    expect(await hasOwnedArchiveSource('source')).toBe(true)
    expect(await hasOwnedArchiveSource('missing')).toBe(false)
    expect(client.from).not.toHaveBeenCalled()
  })
})
