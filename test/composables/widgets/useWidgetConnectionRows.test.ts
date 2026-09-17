// The rows behind a widget's connections popover. They come from merging two very
// different detectors, and the merge rules are the whole feature:
//   - the runtime bridge's OBSERVED venues (accurate, includes auto-selected ones
//     the code never names), and
//   - a static scan of the active code for `provider: '…'` literals, plus the venue
//     ids a shared artifact was published with.
// The scan is a heuristic over arbitrary generated source, so only ids that name a
// REAL venue/provider are admitted — otherwise any `provider: 'foo'` string in a
// comment would invent a row. Observed usage is trusted unconditionally.
// Also pinned here: the keyless rule (a public-data venue with no stored credential
// is "keyless", not "not connected"), the name fallback chain, the connection row
// shape the popover renders, and the custom-fetch passthrough.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useWidgetConnectionRows } from '~/composables/widgets/useWidgetConnectionRows'
import { useWidgetConnections } from '~/composables/widgets/useWidgetConnections'
import { addWidgetPin, useWidgetChatPrefsMap } from '~/composables/widgets/useWidgetChatPrefs'
import { urlPinId } from '~/connections/urlPin'
import type { Connection } from '~/connections/connectionTypes'

// `record()` persists the venue list fire-and-forget; keep IndexedDB out of it.
vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(async () => undefined),
  setWidgetVenues: vi.fn(async () => {})
}))

function conn(over: Partial<Connection> & Pick<Connection, 'id' | 'venueId'>): Connection {
  return {
    label: over.id,
    environment: null,
    scope: 'both',
    credentials: {},
    status: 'active',
    connectedAt: 0,
    ...over
  }
}

function seedConnections(list: Connection[]) {
  useState<Record<string, Connection>>('nexow:connections', () => ({})).value =
    Object.fromEntries(list.map((c) => [c.id, c]))
}

function resetUsage() {
  useState<Record<string, unknown>>('nexow:widget-conn-usage', () => ({})).value = {}
}

function resetPins() {
  useWidgetChatPrefsMap().value = {}
}

describe('useWidgetConnectionRows', () => {
  beforeEach(() => {
    seedConnections([])
    resetUsage()
    resetPins()
  })

  it('merges observed venues with code literals, deduping the overlap', () => {
    useWidgetConnections().record('w1', { venueId: 'binance' })
    useWidgetConnections().record('w1', { venueId: 'kraken' })

    const { buildRows } = useWidgetConnectionRows()
    const rows = buildRows('w1', `
      const a = await ctx.data.history({ provider: 'binance', symbol: 'BTCUSDT' })
      const b = await ctx.data.history({ provider: 'oanda', symbol: 'EUR_USD' })
    `)

    // binance came from BOTH sources and must appear once; kraken is bridge-only
    // (auto-selected, never named in the code); oanda is code-only.
    expect(rows.venues.map((v) => v.venueId).sort()).toEqual(['binance', 'kraken', 'oanda'])
  })

  it('refuses scanned ids that name no real venue or provider', () => {
    const { buildRows } = useWidgetConnectionRows()
    const rows = buildRows('w-junk', `
      // provider: 'not_a_venue' in a comment, and a config key that looks like one
      const opts = { provider: 'totally-made-up' }
      await ctx.data.history({ provider: 'binance' })
    `)

    expect(rows.venues.map((v) => v.venueId)).toEqual(['binance'])
  })

  it('trusts a bridge-observed venue even when the catalog does not know it', () => {
    // Observation beats the whitelist: the bridge only records what it actually
    // resolved, so a row is better than silently dropping it.
    useWidgetConnections().record('w-unknown', { venueId: 'experimental_feed' })

    const rows = useWidgetConnectionRows().buildRows('w-unknown', '')

    expect(rows.venues).toHaveLength(1)
    // With neither a catalog venue nor a provider, the id itself is the label.
    expect(rows.venues[0]).toMatchObject({ venueId: 'experimental_feed', name: 'experimental_feed', keyless: false })
    expect(rows.venues[0]!.venue).toBeUndefined()
  })

  it('admits publish-time stored venue ids through the same whitelist', () => {
    const { buildRows } = useWidgetConnectionRows()

    // An installed artifact carries the ids its author's runtime resolved, so the
    // popover can offer "Connect" before this device has ever run the widget.
    const rows = buildRows('w-installed', '', ['oanda', 'made-up-venue'])

    expect(rows.venues.map((v) => v.venueId)).toEqual(['oanda'])
    expect(rows.venues[0]!.name).toBe('OANDA')
  })

  it('flags a keyless venue only while it has no stored credential', () => {
    const { buildRows } = useWidgetConnectionRows()

    // Binance public data needs no key at all.
    const keyless = buildRows('w-keyless', `ctx.data.history({ provider: 'binance' })`)
    expect(keyless.venues[0]).toMatchObject({ venueId: 'binance', keyless: true })

    // Once the user adds a key (for trading), the row is a normal connection row.
    seedConnections([conn({ id: 'c1', venueId: 'binance', label: 'Binance live' })])
    const keyed = buildRows('w-keyless', `ctx.data.history({ provider: 'binance' })`)
    expect(keyed.venues[0]!.keyless).toBe(false)
    expect(keyed.venues[0]!.connections).toHaveLength(1)
  })

  it('never calls a key-requiring venue keyless, connected or not', () => {
    const { buildRows } = useWidgetConnectionRows()
    const rows = buildRows('w-keyed', `ctx.data.history({ provider: 'oanda' })`)
    expect(rows.venues[0]).toMatchObject({ venueId: 'oanda', keyless: false })
    expect(rows.venues[0]!.connections).toEqual([])
  })

  it('renders every connection for a venue, oldest first, with the fields the popover shows', () => {
    seedConnections([
      conn({ id: 'live', venueId: 'oanda', label: 'OANDA live', environment: 'live', status: 'error', connectedAt: 200 }),
      conn({ id: 'demo', venueId: 'oanda', label: 'OANDA demo', environment: 'demo', status: 'active', connectedAt: 100 }),
      conn({ id: 'other', venueId: 'alpaca', label: 'Alpaca', connectedAt: 50 })
    ])

    const rows = useWidgetConnectionRows().buildRows('w-multi', `ctx.data.history({ provider: 'oanda' })`)

    expect(rows.venues).toHaveLength(1)
    expect(rows.venues[0]!.connections).toEqual([
      { id: 'demo', label: 'OANDA demo', env: 'demo', status: 'active' },
      { id: 'live', label: 'OANDA live', env: 'live', status: 'error' }
    ])
  })

  it('names a venue from the catalog and carries the catalog entry through', () => {
    const rows = useWidgetConnectionRows().buildRows('w-name', `ctx.data.history({ provider: 'kraken' })`)
    expect(rows.venues[0]!.name).toBe('Kraken')
    expect(rows.venues[0]!.venue?.id).toBe('kraken')
  })

  it('reports a widget that fetches its own data, and stays null when it does not', () => {
    const { buildRows } = useWidgetConnectionRows()

    const custom = buildRows('w-custom', `
      import * as d3 from 'https://esm.sh/d3'
      const r = await fetch('https://api.example.com/v1/quotes')
    `)
    // The module CDN is code, not data — only the real data host is attributed.
    expect(custom.custom).toEqual({ hosts: ['api.example.com'] })

    const clean = buildRows('w-clean', `await ctx.data.history({ provider: 'binance' })`)
    expect(clean.custom).toBeNull()
  })

  // PUBLIC APIS. ctx.data.http() has no venue, no key and no connection row behind it,
  // so before this a widget living entirely off open data produced no rows whatsoever
  // — every "what is this wired to?" surface reported nothing.
  it('carries the public API hosts the code reads through the keyless proxy', () => {
    const rows = useWidgetConnectionRows().buildRows('w-open', `
      const BASE = 'https://api.frankfurter.app'
      const r = await ctx.data.http({ url: BASE + '/latest' })
    `)
    expect(rows.openApis.map((a) => a.host)).toEqual(['api.frankfurter.app'])
    // It goes out through our own proxy, so it is not the blocked kind of fetch.
    expect(rows.custom).toBeNull()
    expect(rows.venues).toEqual([])
  })

  it('a widget with no usage, no literals and no fetch produces no rows at all', () => {
    const rows = useWidgetConnectionRows().buildRows('w-empty', 'export async function render() {}')
    expect(rows).toEqual({ venues: [], openApis: [], custom: null, addedUrls: [] })
  })

  // ADDED ENDPOINTS. Everything above is derived from the code, so a source could only
  // ever appear AFTER a build used it — which is why a URL could not be attached to a
  // widget that already existed. A `url:` pin is the row that exists before that.
  it('lists the endpoints the user pinned to this widget, and nobody else\'s', () => {
    const { buildRows } = useWidgetConnectionRows()
    const prefs = useWidgetChatPrefsMap()
    const url = 'https://api.example.com/v1/items'
    addWidgetPin(prefs, 'w-pinned', urlPinId(url))
    // A venue pin on the same widget is NOT an endpoint and must not leak into the list.
    addWidgetPin(prefs, 'w-pinned', 'oanda')

    expect(buildRows('w-pinned', '').addedUrls).toEqual([urlPinId(url)])
    expect(buildRows('w-other', '').addedUrls).toEqual([])
  })

  it('keeps a pinned endpoint listed once the widget actually calls it', () => {
    const { buildRows } = useWidgetConnectionRows()
    const url = 'https://api.frankfurter.app/latest'
    addWidgetPin(useWidgetChatPrefsMap(), 'w-both', urlPinId(url))

    const rows = buildRows('w-both', `await ctx.data.http({ url: '${url}' })`)
    // Two different questions: what it was given, and what it does. Dropping the pin
    // once the code caught up would make the row the user added look forgotten.
    expect(rows.addedUrls).toEqual([urlPinId(url)])
    expect(rows.openApis.map((a) => a.host)).toEqual(['api.frankfurter.app'])
  })

  it('keeps each widget rows separate', () => {
    useWidgetConnections().record('w-a', { venueId: 'binance' })
    useWidgetConnections().record('w-b', { venueId: 'kraken' })

    const { buildRows } = useWidgetConnectionRows()
    expect(buildRows('w-a', '').venues.map((v) => v.venueId)).toEqual(['binance'])
    expect(buildRows('w-b', '').venues.map((v) => v.venueId)).toEqual(['kraken'])
  })
})
