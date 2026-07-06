// Public surface of the connector feature. Two layers live here:
//   providers/   — the executable broker/exchange/data adapters + registry
//   *.ts (root) — connection management: the Connection model, the browsable
//                 catalog, IndexedDB persistence, and doc/brief loading.
// The provider surface is re-exported here so `~/connectors` keeps resolving the
// registry and adapter types; import the management modules by their own path
// (e.g. `~/connectors/connectionCatalog`).

export type { MarketProvider, ProviderConnection, ConnectField, ValidateResult } from './providers'
export {
  DIRECT_FLAG_KEYS,
  DIRECT_BLOCKED_VENUES,
  DIRECT_LOCAL_VENUES,
  connectorDirectEnabled,
  directFlagStorageKey,
  type DirectFlagKey
} from './providers'
export { PROVIDERS, PROVIDER_LIST, defaultProviderFor } from './providers'
