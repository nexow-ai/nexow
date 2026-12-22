// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'

const userData = vi.hoisted(() => ({
  readUserDoc: vi.fn(async () => ({ venueId: 'oanda', environment: 'demo' })),
  openUserConnection: vi.fn(async () => ({ providerId: 'oanda', environment: 'demo', accountId: null, credentials: { apiKey: 'k' } }))
}))
vi.mock('~~/server/utils/copilotUserData', () => userData)
vi.mock('~~/server/utils/secretBox', () => ({
  decryptSecret: vi.fn(async () => '{"apiKey":"cloud-key"}'),
  keyFingerprint: vi.fn(async () => 'fp')
}))

import { openAccountConnection, openCloudConnection } from '~~/server/utils/widgetApps/ownerConnections'

const LEGACY_ID = '7d1f0c2a-4b9e-4f3a-9c1d-2e8b5a6f7c90'

/** A supabase client whose bot_connections lookup answers `row`. */
function fakeDb(row: Record<string, unknown> | null) {
  const single = vi.fn(async () => (row ? { data: row, error: null } : { data: null, error: { code: 'PGRST116' } }))
  const query = { select: vi.fn(() => query), eq: vi.fn(() => query), single }
  return { from: vi.fn(() => query), query }
}

describe('openCloudConnection', () => {
  it('answers "not found" for a vault id without asking Postgres', async () => {
    const db = fakeDb(null)
    await expect(openCloudConnection(db as never, 'u1', 'oanda')).rejects.toThrow(/not found/)
    expect(db.from).not.toHaveBeenCalled()
  })

  it('still opens a legacy uuid connection', async () => {
    const db = fakeDb({ provider_id: 'oanda', environment: 'practice', account_id: 'acc', secret_ciphertext: 'c', secret_iv: 'iv' })
    const conn = await openCloudConnection(db as never, 'u1', LEGACY_ID)
    expect(db.from).toHaveBeenCalledWith('bot_connections')
    expect(db.query.eq).toHaveBeenCalledWith('id', LEGACY_ID)
    expect(conn).toEqual({ providerId: 'oanda', environment: 'practice', accountId: 'acc', credentials: { apiKey: 'cloud-key' } })
  })
})

describe('openAccountConnection', () => {
  it('goes straight to the vault for a vault id', async () => {
    const db = fakeDb(null)
    const conn = await openAccountConnection(db as never, 'u1', 'oanda')
    expect(db.from).not.toHaveBeenCalled()
    expect(userData.readUserDoc).toHaveBeenCalledWith(db, 'u1', 'connection', 'oanda')
    expect(conn.providerId).toBe('oanda')
  })
})
