// Public surface of the provider layer: the executable broker / exchange / data
// adapters plus the shared machinery they're built on. Each venue has its own
// sibling file; add one by creating it and registering it in ./registry.

export type { MarketProvider, ProviderConnection, ConnectField, ValidateResult } from './lib/types'
export {
  DIRECT_FLAG_KEYS,
  DIRECT_BLOCKED_VENUES,
  DIRECT_LOCAL_VENUES,
  connectionDirectEnabled,
  directFlagStorageKey,
  type DirectFlagKey
} from './lib/direct'
export { PROVIDERS, PROVIDER_LIST, defaultProviderFor } from './lib/registry'
