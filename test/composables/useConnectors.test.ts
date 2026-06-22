import { describe, it, expect, vi } from 'vitest'

// Stub the IndexedDB-backed connector store so connect/disconnect persistence is
// observable without touching real storage.
vi.mock('~/utils/connectorDb', () => ({
  getAllConnections: vi.fn(async () => []),
  saveConnection: vi.fn(async () => {}),
  deleteConnection: vi.fn(async () => {})
}))

import { useConnectors } from '~/composables/useConnectors'
import { saveConnection, deleteConnection } from '~/utils/connectorDb'

describe('useConnectors', () => {
  it('connect() adds a keyless provider and persists it', async () => {
    const { connect, isConnected, connections } = useConnectors()
    expect(isConnected('binance')).toBe(false)

    await connect('binance', { apiKey: '' })

    expect(isConnected('binance')).toBe(true)
    expect(connections.value.binance).toMatchObject({ providerId: 'binance' })
    expect(saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({ providerId: 'binance' })
    )
  })

  it('disconnect() removes the provider from reactive state and persistence', async () => {
    const { connect, disconnect, isConnected } = useConnectors()
    await connect('binance', { apiKey: '' })
    expect(isConnected('binance')).toBe(true)

    await disconnect('binance')

    expect(isConnected('binance')).toBe(false)
    expect(deleteConnection).toHaveBeenCalledWith('binance')
  })

  it('connect() throws on an unknown provider', async () => {
    const { connect } = useConnectors()
    await expect(connect('nope', { apiKey: 'x' })).rejects.toThrow(/Unknown provider/)
  })

  it('providerInfo() marks keyless providers connected and key-required ones disconnected', async () => {
    const { disconnect, providerInfo } = useConnectors()
    // Ensure OANDA (requiresKey) is not connected for this assertion.
    await disconnect('oanda')

    const info = providerInfo()
    const binance = info.find((p) => p.id === 'binance')!
    const oanda = info.find((p) => p.id === 'oanda')!

    // Keyless providers are always usable regardless of a stored connection.
    expect(binance.connected).toBe(true)
    // Key-required providers are only "connected" once a connection exists.
    expect(oanda.connected).toBe(false)
    expect(oanda).toMatchObject({ id: 'oanda', name: 'OANDA' })
  })
})
