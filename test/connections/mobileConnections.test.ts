// The mobile frame's connection source (~/connections/mobileConnections): the
// worker's joined records become the Connection the bridge already knows how to
// refuse or use, and useConnections reads through the source instead of the
// browser's store once the frame sets it.

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('~/connections/connectionDb', () => ({
  listConnections: vi.fn(async () => []),
  saveConnection: vi.fn(async (c: unknown) => c),
  deleteConnectionById: vi.fn(async () => {})
}))
vi.mock('~/connections/connectionCatalog', () => ({
  getVenue: vi.fn(() => undefined),
  venueMatchesQuery: vi.fn(() => false)
}))
vi.mock('~/connections/connectionDocs', () => ({
  loadBrief: vi.fn(async () => null),
  listDocs: vi.fn(() => [])
}))

import { MobileStepUpError, connectionFromMobilePayload, mobileConnectionsSource } from '~/connections/mobileConnections'
import { useConnections } from '~/composables/connections/useConnections'
import { listConnections } from '~/connections/connectionDb'

describe('connectionFromMobilePayload', () => {
  it('turns a joined record into a Connection with a resolvable default account', () => {
    const conn = connectionFromMobilePayload({
      id: 'c-1',
      venueId: 'oanda',
      label: 'OANDA demo',
      environment: 'demo',
      scope: 'both',
      status: 'active',
      connectedAt: 1,
      accounts: [{ id: '001', label: 'Primary' }],
      credentials: { apiKey: 'k' }
    })
    expect(conn).toMatchObject({ id: 'c-1', venueId: 'oanda', defaultAccountId: '001', credentials: { apiKey: 'k' } })
    expect(conn?.credentialsUnavailable).toBeUndefined()
  })

  it('keeps the unreadable-secret marker, which is what makes the bridge refuse the call', () => {
    const conn = connectionFromMobilePayload({ id: 'c-2', venueId: 'oanda', credentials: {}, credentialsUnavailable: true })
    expect(conn?.credentialsUnavailable).toBe(true)
  })

  it('drops what is not a connection', () => {
    expect(connectionFromMobilePayload(null)).toBeNull()
    expect(connectionFromMobilePayload({ id: 'x' })).toBeNull()
    expect(connectionFromMobilePayload({ venueId: 'oanda' })).toBeNull()
  })
})

describe('useConnections with a mobile source', () => {
  beforeEach(() => {
    const { connections, useSource } = useConnections()
    connections.value = {}
    useSource(null)
    vi.clearAllMocks()
  })

  it('lists through the source, scoped to the widget, with the Bearer token', async () => {
    const fetchMock = vi.fn(async () => ({
      connections: [{ id: 'c-1', venueId: 'oanda', label: 'OANDA', credentials: { apiKey: 'k' } }]
    }))
    vi.stubGlobal('$fetch', fetchMock)
    const { useSource, ensureLoaded, runtimeConnFor, isVenueConnected } = useConnections()
    useSource(mobileConnectionsSource('widget-1', 'tok'))
    await ensureLoaded()

    expect(fetchMock).toHaveBeenCalledWith('/api/mobile/widgets/widget-1/connections', {
      headers: { authorization: 'Bearer tok' }
    })
    expect(listConnections).not.toHaveBeenCalled()
    expect(isVenueConnected('oanda')).toBe(true)
    expect(runtimeConnFor('oanda')?.apiKey).toBe('k')
  })

  it('retires a listing the boot already made from the empty browser store', async () => {
    const { ensureLoaded, useSource, connections } = useConnections()
    // The boot plugins listed first: nothing in IndexedDB, `loaded` true.
    await ensureLoaded()
    expect(listConnections).toHaveBeenCalledTimes(1)

    vi.stubGlobal('$fetch', vi.fn(async () => ({
      connections: [{ id: 'c-9', venueId: 'finnhub', label: 'Finnhub', credentials: { apiKey: 'f' } }]
    })))
    useSource(mobileConnectionsSource('widget-1', 'tok'))
    await ensureLoaded()
    expect(Object.keys(connections.value)).toEqual(['c-9'])
  })

  it('a step-up refusal says so instead of reading as "not connected"', async () => {
    vi.stubGlobal('$fetch', vi.fn(async () => {
      throw Object.assign(new Error('403'), { statusCode: 403, data: { statusCode: 403, data: { stepUp: 'mfa' } } })
    }))
    const err = await mobileConnectionsSource('widget-1', 'tok')().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(MobileStepUpError)
    expect((err as MobileStepUpError).stepUp).toBe('mfa')
    expect((err as Error).message).toMatch(/authenticator/)
  })

  it('any other failure is passed through untouched', async () => {
    const boom = Object.assign(new Error('500'), { statusCode: 500 })
    vi.stubGlobal('$fetch', vi.fn(async () => { throw boom }))
    await expect(mobileConnectionsSource('widget-1', 'tok')()).rejects.toBe(boom)
  })

  it('null restores the browser store', async () => {
    const { useSource, ensureLoaded } = useConnections()
    useSource(mobileConnectionsSource('widget-1', 'tok'))
    useSource(null)
    await ensureLoaded()
    expect(listConnections).toHaveBeenCalledTimes(1)
  })
})
