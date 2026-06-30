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
    expect(directStatus('oanda')).toBe('available')
    expect(supportsDirect('oanda')).toBe(true)
  })

  it('reports a disabled-with-reason toggle for proxy-only-by-design venues', () => {
    // Coinbase is CORS-blocked + would expose the raw signing key: shown, locked off.
    expect(directStatus('coinbase')).toBe('blocked')
    expect(supportsDirect('coinbase')).toBe(false)
    expect(directBlockedReason('coinbase')).toBe(DIRECT_BLOCKED_VENUES.coinbase)
    // BitMEX is only partly direct (live WS yes, REST no CORS): also shown locked off.
    expect(directStatus('bitmex')).toBe('blocked')
    expect(supportsDirect('bitmex')).toBe(false)
    expect(directBlockedReason('bitmex')).toBe(DIRECT_BLOCKED_VENUES.bitmex)
  })

  it('reports no toggle for unrelated venues', () => {
    expect(directStatus('binance')).toBe('none')
    expect(directBlockedReason('binance')).toBeUndefined()
  })
})
