// Per-venue "connect directly from the browser" preference.
//
// For the CORS-friendly venues (OANDA, Alpaca, Alpha Vantage) the browser can
// call the venue's API straight, skipping the Nitro proxy. The routing decision
// is read synchronously on the hot request path by connectorDirectEnabled() in
// utils/providers.ts straight off localStorage; this composable is the reactive
// MIRROR the UI binds to. Both share the same localStorage keys
// (`nexow:<key>-direct`), so a toggle here is picked up by the next request with
// no reload. Non-secret preference → localStorage (mirrors useApiKey's mode).
//
// Module-level refs make this a singleton so every venue card and any future
// settings surface share one reactive source.

import { ref } from 'vue'
import { DIRECT_FLAG_KEYS, DIRECT_BLOCKED_VENUES, type DirectFlagKey } from '~/connectors'

/** Direct-routing availability for a venue: a working toggle, a deliberately
 *  disabled toggle with an explanation, or nothing at all. */
export type DirectStatus = 'available' | 'blocked' | 'none'

const FLAG_KEYS = Object.values(DIRECT_FLAG_KEYS) as DirectFlagKey[]
const _state = ref<Record<DirectFlagKey, boolean>>({ oanda: false, alpaca: false, av: false })
let _initialized = false

function flagKeyFor(venueId: string): DirectFlagKey | undefined {
  return (DIRECT_FLAG_KEYS as Record<string, DirectFlagKey>)[venueId]
}

export function useConnectorDirect() {
  if (import.meta.client && !_initialized) {
    _initialized = true
    for (const k of FLAG_KEYS) _state.value[k] = localStorage.getItem(`nexow:${k}-direct`) === '1'
  }

  /** Whether a venue (by registry/catalog id) can be called browser-direct. */
  function supportsDirect(venueId: string): boolean {
    return flagKeyFor(venueId) !== undefined
  }

  /** Direct-routing status for the UI: a working toggle, a disabled toggle with a
   *  reason (proxy-only by design), or no toggle at all. */
  function directStatus(venueId: string): DirectStatus {
    if (flagKeyFor(venueId)) return 'available'
    if (DIRECT_BLOCKED_VENUES[venueId]) return 'blocked'
    return 'none'
  }

  /** i18n key explaining why a 'blocked' venue stays proxy-only (else undefined). */
  function directBlockedReason(venueId: string): string | undefined {
    return DIRECT_BLOCKED_VENUES[venueId]
  }

  /** Reactive read for the UI. (providers.ts reads localStorage directly.) */
  function isDirect(venueId: string): boolean {
    const k = flagKeyFor(venueId)
    return k ? _state.value[k] : false
  }

  function setDirect(venueId: string, on: boolean): void {
    const k = flagKeyFor(venueId)
    if (!k) return
    _state.value[k] = on
    if (!import.meta.client) return
    if (on) localStorage.setItem(`nexow:${k}-direct`, '1')
    else localStorage.removeItem(`nexow:${k}-direct`)
  }

  return { supportsDirect, directStatus, directBlockedReason, isDirect, setDirect }
}
