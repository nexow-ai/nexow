// Per-venue "connect directly from the browser" preference.
//
// For the CORS-friendly venues (OANDA, Alpaca, Alpha Vantage) the browser can
// call the venue's API straight, skipping the Nitro proxy. The routing decision
// is read synchronously on the hot request path by connectionDirectEnabled() in
// ~/connections/providers/lib/direct.ts straight off localStorage; this composable
// is the reactive MIRROR the UI binds to. Both build the same localStorage keys
// through directFlagStorageKey() (`nexow:<key>-direct`), so a toggle here is picked
// up by the next request with no reload. Non-secret preference → localStorage
// (mirrors useApiKey's mode).
//
// Module-level refs make this a singleton so every venue card and any future
// settings surface share one reactive source. A `storage` listener keeps that
// mirror accurate when the flag is toggled in ANOTHER tab (the router reads live,
// so routing is never stale — this only fixes cross-tab UI display).

import { ref } from 'vue'
import { DIRECT_FLAG_KEYS, DIRECT_BLOCKED_VENUES, DIRECT_LOCAL_VENUES, directFlagStorageKey, type DirectFlagKey } from '~/connections'

/** Direct-routing availability for a venue:
 *   - 'available' — a working toggle (CORS lets the browser call the venue direct).
 *   - 'blocked'   — a disabled toggle with a CAUTION reason (proxy-only by design).
 *   - 'local'     — a disabled toggle with a REASSURING reason: already as local as
 *                   it gets (e.g. Interactive Brokers' on-machine gateway).
 *   - 'none'      — no toggle at all. */
export type DirectStatus = 'available' | 'blocked' | 'local' | 'none'

const FLAG_KEYS = Object.values(DIRECT_FLAG_KEYS) as DirectFlagKey[]
// Derived from FLAG_KEYS (not hardcoded) so adding a venue to DIRECT_FLAG_KEYS can
// never leave this initial map missing a key.
const _state = ref<Record<DirectFlagKey, boolean>>(
  Object.fromEntries(FLAG_KEYS.map((k) => [k, false])) as Record<DirectFlagKey, boolean>
)
let _initialized = false

// storageKey -> flag key, so a cross-tab `storage` event maps back to its flag.
const KEY_BY_STORAGE = new Map<string, DirectFlagKey>(FLAG_KEYS.map((k) => [directFlagStorageKey(k), k]))

function flagKeyFor(venueId: string): DirectFlagKey | undefined {
  return (DIRECT_FLAG_KEYS as Record<string, DirectFlagKey>)[venueId]
}

function hydrateFlags() {
  for (const k of FLAG_KEYS) _state.value[k] = localStorage.getItem(directFlagStorageKey(k)) === '1'
}

export function useConnectionDirect() {
  if (import.meta.client && !_initialized) {
    _initialized = true
    hydrateFlags()
    // Keep the mirror in sync when the flag is toggled in another tab. (The `storage`
    // event fires only in tabs OTHER than the one that wrote it — same-tab updates go
    // through setDirect below.) A null key means localStorage was cleared → re-hydrate.
    window.addEventListener('storage', (e) => {
      if (e.key === null) return hydrateFlags()
      const k = KEY_BY_STORAGE.get(e.key)
      if (k) _state.value[k] = e.newValue === '1'
    })
  }

  /** Whether a venue (by registry/catalog id) can be called browser-direct. */
  function supportsDirect(venueId: string): boolean {
    return flagKeyFor(venueId) !== undefined
  }

  /** Direct-routing status for the UI: a working toggle, a disabled toggle with a
   *  caution ('blocked') or reassuring ('local') reason, or no toggle at all. */
  function directStatus(venueId: string): DirectStatus {
    if (flagKeyFor(venueId)) return 'available'
    if (DIRECT_BLOCKED_VENUES[venueId]) return DIRECT_LOCAL_VENUES.has(venueId) ? 'local' : 'blocked'
    return 'none'
  }

  /** i18n key explaining why a venue's direct toggle is locked off — for both the
   *  caution ('blocked') and reassuring ('local') cases (else undefined). */
  function directBlockedReason(venueId: string): string | undefined {
    return DIRECT_BLOCKED_VENUES[venueId]
  }

  /** Reactive read for the UI. (The router reads localStorage directly.) */
  function isDirect(venueId: string): boolean {
    const k = flagKeyFor(venueId)
    return k ? _state.value[k] : false
  }

  function setDirect(venueId: string, on: boolean): void {
    const k = flagKeyFor(venueId)
    if (!k) return
    _state.value[k] = on
    if (!import.meta.client) return
    if (on) localStorage.setItem(directFlagStorageKey(k), '1')
    else localStorage.removeItem(directFlagStorageKey(k))
  }

  return { supportsDirect, directStatus, directBlockedReason, isDirect, setDirect }
}
