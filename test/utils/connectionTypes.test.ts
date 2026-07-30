import { describe, it, expect } from 'vitest'
import {
  normalizeConnection,
  toRuntimeConn,
  type Connection
} from '~/connections/connectionTypes'

function baseConn(over: Partial<Connection> = {}): Connection {
  return {
    id: 'c1',
    venueId: 'oanda',
    label: 'OANDA (demo)',
    environment: 'demo',
    scope: 'both',
    credentials: { apiKey: 'tok' },
    accounts: [
      { id: '001-001-1-001', label: 'Main', currency: 'USD' },
      { id: '001-001-1-002', label: 'Hedge', currency: 'EUR' }
    ],
    defaultAccountId: '001-001-1-001',
    status: 'active',
    connectedAt: 1,
    ...over
  }
}

describe('toRuntimeConn', () => {
  it('translates demo -> practice and picks the default account', () => {
    const rc = toRuntimeConn(baseConn())
    expect(rc.providerId).toBe('oanda')
    expect(rc.apiKey).toBe('tok')
    expect(rc.meta?.environment).toBe('practice')
    expect(rc.meta?.accountId).toBe('001-001-1-001')
  })

  it('translates live -> live and honours an explicit account', () => {
    const rc = toRuntimeConn(baseConn({ environment: 'live' }), '001-001-1-002')
    expect(rc.meta?.environment).toBe('live')
    expect(rc.meta?.accountId).toBe('001-001-1-002')
  })

  it('falls back to the first account when no default is set', () => {
    const rc = toRuntimeConn(baseConn({ defaultAccountId: undefined }))
    expect(rc.meta?.accountId).toBe('001-001-1-001')
  })

  it('carries extra credentials into meta and omits accountId when there are no accounts', () => {
    const rc = toRuntimeConn(
      baseConn({ credentials: { apiKey: 'k', passphrase: 'p' }, accounts: [], defaultAccountId: undefined })
    )
    expect(rc.apiKey).toBe('k')
    expect(rc.meta?.passphrase).toBe('p')
    expect(rc.meta?.accountId).toBeUndefined()
  })
})

describe('normalizeConnection', () => {
  it('folds a legacy single accountId into accounts[] and drops the legacy fields', () => {
    const legacy = {
      ...baseConn({ accounts: undefined, defaultAccountId: undefined }),
      accountId: '001-001-9-001',
      accountLabel: 'Legacy'
    } as unknown as Connection
    const n = normalizeConnection(legacy)
    expect(n.accounts).toEqual([{ id: '001-001-9-001', label: 'Legacy' }])
    expect(n.defaultAccountId).toBe('001-001-9-001')
    expect((n as unknown as Record<string, unknown>).accountId).toBeUndefined()
    expect((n as unknown as Record<string, unknown>).accountLabel).toBeUndefined()
  })

  it('fills a missing defaultAccountId from the first account', () => {
    const n = normalizeConnection(baseConn({ defaultAccountId: undefined }))
    expect(n.defaultAccountId).toBe('001-001-1-001')
  })

  it('leaves an account-less connection with an empty list', () => {
    const n = normalizeConnection(baseConn({ accounts: undefined, defaultAccountId: undefined }))
    expect(n.accounts).toEqual([])
    expect(n.defaultAccountId).toBeUndefined()
  })
})
