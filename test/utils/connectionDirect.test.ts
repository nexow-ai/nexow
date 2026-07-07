// Guards the BYOK key-routing invariant: the browser-direct transport flag is a
// per-venue OPT-IN. With no flag set, every venue must route through the Nitro
// proxy (connectionDirectEnabled === false) so a bearer token / API secret never
// leaves the browser for a third-party host unless the user explicitly enabled it.
// Runs in the default `nuxt` environment so `import.meta.client` is true and
// localStorage (happy-dom) is available.
import { describe, it, expect, beforeEach } from 'vitest'
import { connectionDirectEnabled, directFlagStorageKey, DIRECT_FLAG_KEYS, DIRECT_BLOCKED_VENUES, type DirectFlagKey } from '~/connections'
import { useConnectionDirect } from '~/composables/connections/useConnectionDirect'

const VENUES = Object.values(DIRECT_FLAG_KEYS) as DirectFlagKey[]

describe('connectionDirectEnabled', () => {
  beforeEach(() => {
    for (const v of VENUES) localStorage.removeItem(`nexow:${v}-direct`)
  })

  it('defaults to off (routes through the proxy) for every venue when no flag is set', () => {
    for (const v of VENUES) expect(connectionDirectEnabled(v)).toBe(false)
  })

  it('is on only for the venue whose flag is set to "1"', () => {
    localStorage.setItem('nexow:oanda-direct', '1')
    expect(connectionDirectEnabled('oanda')).toBe(true)
    // Setting one venue's flag must not enable the others.
    for (const v of VENUES.filter((x) => x !== 'oanda')) {
      expect(connectionDirectEnabled(v)).toBe(false)
    }
  })

  it('treats any value other than "1" as off', () => {
    localStorage.setItem('nexow:alpaca-direct', 'true')
    expect(connectionDirectEnabled('alpaca')).toBe(false)
  })
})

describe('useConnectionDirect.directStatus', () => {
  const { supportsDirect, directStatus, directBlockedReason } = useConnectionDirect()

  it('reports a working toggle for CORS-friendly venues', () => {
    for (const id of ['oanda', 'alpaca', 'alpha_vantage', 'intrinio', 'polygon_io', 'trading_economics']) {
      expect(directStatus(id)).toBe('available')
      expect(supportsDirect(id)).toBe(true)
    }
  })

  it('reports a caution (blocked) toggle for proxy-only-by-design venues', () => {
    // Each connectable-but-not-direct venue shows the locked-off toggle + a reason,
    // so the routing story stays transparent (never silently hidden). Covers both
    // shapes: partly-direct (public data direct, keyed calls proxied) and
    // fully-proxy-only.
    for (const id of ['coinbase', 'bitmex', 'fxcm', 'binance', 'deribit']) {
      expect(directStatus(id)).toBe('blocked')
      expect(supportsDirect(id)).toBe(false)
      expect(directBlockedReason(id)).toBe(DIRECT_BLOCKED_VENUES[id])
    }
  })

  it('reports a reassuring (local) toggle for already-on-machine venues', () => {
    // Interactive Brokers runs through a gateway on the user's own machine, so its
    // locked-off toggle is shown in the positive 'local' tone, not the caution one.
    expect(directStatus('interactive_brokers')).toBe('local')
    expect(supportsDirect('interactive_brokers')).toBe(false)
    expect(directBlockedReason('interactive_brokers')).toBe(DIRECT_BLOCKED_VENUES.interactive_brokers)
  })

  it('reports no toggle for a venue in neither direct map', () => {
    // A venue that is in neither DIRECT_FLAG_KEYS nor DIRECT_BLOCKED_VENUES (an
    // unknown/unconfigured id) shows no toggle at all — the fall-through case.
    expect(directStatus('__not_a_venue__')).toBe('none')
    expect(directBlockedReason('__not_a_venue__')).toBeUndefined()
  })
})

describe('directFlagStorageKey', () => {
  it('builds the canonical nexow:<key>-direct localStorage key', () => {
    expect(directFlagStorageKey('oanda')).toBe('nexow:oanda-direct')
    expect(directFlagStorageKey('av')).toBe('nexow:av-direct')
  })
})

describe('useConnectionDirect cross-tab sync', () => {
  const { isDirect } = useConnectionDirect()

  beforeEach(() => {
    for (const v of VENUES) localStorage.removeItem(directFlagStorageKey(v))
    // Reset the mirror to a known state via a storage clear event.
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
  })

  it('updates the reactive mirror when another tab toggles a flag (storage event)', () => {
    expect(isDirect('oanda')).toBe(false)
    window.dispatchEvent(new StorageEvent('storage', { key: 'nexow:oanda-direct', newValue: '1' }))
    expect(isDirect('oanda')).toBe(true)
    // Only the touched venue changes.
    expect(isDirect('alpaca')).toBe(false)
    window.dispatchEvent(new StorageEvent('storage', { key: 'nexow:oanda-direct', newValue: null }))
    expect(isDirect('oanda')).toBe(false)
  })

  it('re-hydrates every flag when another tab clears localStorage (null key)', () => {
    localStorage.setItem('nexow:alpaca-direct', '1')
    window.dispatchEvent(new StorageEvent('storage', { key: 'nexow:alpaca-direct', newValue: '1' }))
    expect(isDirect('alpaca')).toBe(true)
    // localStorage.clear() in another tab fires a storage event with a null key.
    localStorage.removeItem('nexow:alpaca-direct')
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(isDirect('alpaca')).toBe(false)
  })
})
