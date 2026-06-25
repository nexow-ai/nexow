// Reactive layer over the connector store. Holds the set of provider connections
// (keyed by provider id) and the connect/disconnect flow. Shared app-wide via
// useState so the header menu and every widget runtime see the same connections.

import { PROVIDERS, PROVIDER_LIST, type ProviderConnection } from '~/utils/providers'
import { deleteConnection, getAllConnections, saveConnection } from '~/utils/connectorDb'

export function useConnectors() {
  // providerId -> connection (key + meta). Reactive and global.
  const connections = useState<Record<string, ProviderConnection>>('nexow:connections', () => ({}))
  const loaded = useState<boolean>('nexow:connections:loaded', () => false)

  async function ensureLoaded() {
    if (loaded.value || !import.meta.client) return
    const all = await getAllConnections()
    const map: Record<string, ProviderConnection> = {}
    for (const c of all) {
      map[c.providerId] = { providerId: c.providerId, apiKey: c.apiKey, meta: c.meta }
    }
    connections.value = map
    loaded.value = true
  }

  function isConnected(providerId: string): boolean {
    return !!connections.value[providerId]
  }

  /** Validate (if the provider supports it), persist, and add to reactive state. */
  async function connect(
    providerId: string,
    input: { apiKey: string; meta?: Record<string, string> }
  ): Promise<void> {
    const provider = PROVIDERS[providerId]
    if (!provider) throw new Error(`Unknown provider: ${providerId}`)
    // Trim at the persistence boundary so stray whitespace from a paste never
    // reaches validation or storage — a trailing space silently breaks the key.
    const apiKey = input.apiKey.trim()
    let meta = input.meta ?? {}
    if (provider.validate) {
      meta = await provider.validate({ apiKey, meta })
    }
    const conn: ProviderConnection = { providerId, apiKey, meta }
    await saveConnection(conn)
    connections.value = { ...connections.value, [providerId]: conn }
  }

  async function disconnect(providerId: string): Promise<void> {
    await deleteConnection(providerId)
    const next = { ...connections.value }
    delete next[providerId]
    connections.value = next
  }

  /** Provider list with live connection status, for the codegen prompt + UI. */
  function providerInfo() {
    return PROVIDER_LIST.map((p) => ({
      id: p.id,
      name: p.name,
      // Keyless providers (binance) are always usable.
      connected: !p.requiresKey || isConnected(p.id)
    }))
  }

  return { connections, ensureLoaded, isConnected, connect, disconnect, providerInfo }
}
