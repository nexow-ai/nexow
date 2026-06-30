// Guards the BYOK key-routing invariant: the browser-direct transport flag is a
// per-venue OPT-IN. With no flag set, every venue must route through the Nitro
// proxy (connectorDirectEnabled === false) so a bearer token / API secret never
// leaves the browser for a third-party host unless the user explicitly enabled it.
// Runs in the default `nuxt` environment so `import.meta.client` is true and
// localStorage (happy-dom) is available.
import { describe, it, expect, beforeEach } from 'vitest'
import { connectorDirectEnabled, DIRECT_FLAG_KEYS, DIRECT_BLOCKED_VENUES, type DirectFlagKey } from '~/connectors'
import { useConnectorDirect } from '~/composables/connections/useConnectorDirect'

const VENUES = Object.values(DIRECT_FLAG_KEYS) as DirectFlagKey[]

describe('connectorDirectEnabled', () => {
  beforeEach(() => {
    for (const v of VENUES) localStorage.removeItem(`nexow:${v}-direct`)
  })

  it('defaults to off (routes through the proxy) for every venue when no flag is set', () => {
    for (const v of VENUES) expect(connectorDirectEnabled(v)).toBe(false)
  })

  it('is on only for the venue whose flag is set to "1"', () => {
    localStorage.setItem('nexow:oanda-direct', '1')
    expect(connectorDirectEnabled('oanda')).toBe(true)
    // Setting one venue's flag must not enable the others.
    for (const v of VENUES.filter((x) => x !== 'oanda')) {
      expect(connectorDirectEnabled(v)).toBe(false)
    }
  })

  it('treats any value other than "1" as off', () => {
    localStorage.setItem('nexow:alpaca-direct', 'true')
    expect(connectorDirectEnabled('alpaca')).toBe(false)
  })
})

describe('useConnectorDirect.directStatus', () => {
  const { supportsDirect, directStatus, directBlockedReason } = useConnectorDirect()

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
