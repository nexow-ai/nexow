// @vitest-environment node
//
// The mobile widget frame's connection listing (server/utils/mobileConnections.ts):
// the join the web browser does in memory, done once on the worker and scoped to
// the venues the widget names. What must hold: a venue the widget never names is
// never decrypted, a secret that will not open marks its connection rather than
// hiding it, and a widget naming nothing gets the whole list (defaultProviderFor
// needs it to choose from).

import { describe, it, expect } from 'vitest'
import { joinMobileConnections, leavesVenueToRuntime, widgetVenueScope } from '~~/server/utils/mobileConnections'
import type { VaultRow } from '~~/server/utils/vaultRows'

const docs = [
  { doc_id: 'c-oanda', data: { id: 'c-oanda', venueId: 'oanda', label: 'OANDA demo', environment: 'demo', hasCredentials: true, connectedAt: 1 } },
  { doc_id: 'c-finnhub', data: { id: 'c-finnhub', venueId: 'finnhub', label: 'Finnhub', hasCredentials: true, connectedAt: 2 } },
  { doc_id: 'c-hn', data: { id: 'c-hn', venueId: 'hackernews', label: 'HN', hasCredentials: false, connectedAt: 3 } },
  // A doc stored under a venue id renamed since — still resolves to the new one.
  { doc_id: 'c-poly', data: { id: 'c-poly', venueId: 'polygon_io', label: 'Massive', hasCredentials: true, connectedAt: 4 } }
]

const rows: VaultRow[] = [
  { name: 'connection:c-oanda', ciphertext: '{"apiKey":"oanda-key"}', iv: '', key_fingerprint: null },
  { name: 'connection:c-finnhub', ciphertext: '{"apiKey":"fh-key"}', iv: '', key_fingerprint: null },
  { name: 'connection:c-poly', ciphertext: 'BROKEN', iv: '', key_fingerprint: 'other' },
  { name: 'anthropic', ciphertext: '{"apiKey":"byok"}', iv: '', key_fingerprint: null }
]

/** A fake secretBox: the "ciphertext" is the plaintext, BROKEN refuses to open. */
const opened: string[] = []
async function open(row: VaultRow): Promise<string> {
  opened.push(row.name)
  if (row.ciphertext === 'BROKEN') throw new Error('auth tag')
  return row.ciphertext
}

describe('widgetVenueScope', () => {
  it('names the venues the widget names, across files, canonicalised', () => {
    const scope = widgetVenueScope(
      "ctx.data.history({ provider: 'oanda', symbol })",
      [{ path: 'feed.js', code: "ctx.data.feed({ provider: \"polygon_io\" })" }]
    )
    expect([...scope].sort()).toEqual(['massive', 'oanda'])
  })

  it('is empty for a widget that names none', () => {
    expect(widgetVenueScope('ctx.data.history({ symbol: "EUR_USD" })').size).toBe(0)
  })

  // The reported bug: a widget naming ONE venue literally and reading OANDA
  // through defaultProviderFor was scoped to the literal, so the frame said
  // "Connect OANDA" while the web tab read it fine.
  it('is every venue when one call leaves the venue to the runtime', () => {
    const code = `
      const quote = await ctx.data.feed({ provider: 'finnhub', symbol: 'AAPL' })
      const bars = await ctx.data.history({ symbol: 'EUR_USD', interval: '1h' })
    `
    expect(widgetVenueScope(code).size).toBe(0)
  })

  it('is every venue for a computed provider', () => {
    expect(widgetVenueScope("const v = 'oanda'\nctx.data.history({ provider: v, symbol })").size).toBe(0)
    expect(widgetVenueScope('ctx.data.history({ provider, symbol })').size).toBe(0)
    expect(widgetVenueScope('ctx.data.history({ provider: `${venue}`, symbol })').size).toBe(0)
  })

  it('is every venue when ctx.data is handed around', () => {
    expect(widgetVenueScope("const data = ctx.data\nawait data.history({ provider: 'oanda' })").size).toBe(0)
  })

  it('adds the venues the runtime recorded to the literals', () => {
    const scope = widgetVenueScope("ctx.data.history({ provider: 'finnhub', symbol })", [], ['oanda', 'polygon_io'])
    expect([...scope].sort()).toEqual(['finnhub', 'massive', 'oanda'])
  })

  it('a dynamic file widens the whole widget', () => {
    const scope = widgetVenueScope(
      "ctx.data.history({ provider: 'oanda', symbol })",
      [{ path: 'feed.js', code: 'ctx.data.history({ symbol })' }]
    )
    expect(scope.size).toBe(0)
  })
})

describe('leavesVenueToRuntime', () => {
  it('is false when every venue call names its provider literally', () => {
    expect(leavesVenueToRuntime(`
      const a = await ctx.data.history({ provider: 'oanda', symbol: 'EUR_USD', interval: '1h' })
      const b = await ctx.data.account({ provider: "oanda" })
      const c = await ctx.data.positions({
        provider: 'oanda',
        account: opts.account
      })
    `)).toBe(false)
  })

  it('ignores the keyless proxy, which names no venue', () => {
    expect(leavesVenueToRuntime("ctx.data.http('https://api.frankfurter.app/latest')\nctx.data.asset({ url })")).toBe(false)
  })

  it('reads a destructured data object', () => {
    expect(leavesVenueToRuntime('const { data } = ctx\nawait data.history({ symbol })')).toBe(true)
  })

  it('reads an options object built elsewhere as unnamed', () => {
    expect(leavesVenueToRuntime("const opts = { symbol: 'EUR_USD' }\nctx.data.history(opts)")).toBe(true)
  })

  it('is false for empty code', () => {
    expect(leavesVenueToRuntime('')).toBe(false)
  })
})

describe('joinMobileConnections', () => {
  it('joins only the venues in scope and opens nothing else', async () => {
    opened.length = 0
    const { connections, undecryptable } = await joinMobileConnections(docs, rows, new Set(['oanda']), open)
    expect(connections).toHaveLength(1)
    expect(connections[0]).toMatchObject({
      id: 'c-oanda',
      venueId: 'oanda',
      label: 'OANDA demo',
      credentials: { apiKey: 'oanda-key' }
    })
    // The flag is the doc's bookkeeping; the frame reads the credentials themselves.
    expect(connections[0]).not.toHaveProperty('hasCredentials')
    expect(connections[0]?.credentialsUnavailable).toBeUndefined()
    // Finnhub's key, the BYOK key: never touched.
    expect(opened).toEqual(['connection:c-oanda'])
    expect(undecryptable).toEqual([])
  })

  it('hands a widget that names no venue the whole list', async () => {
    const { connections } = await joinMobileConnections(docs, rows, new Set(), open)
    expect(connections.map((c) => c.id)).toEqual(['c-oanda', 'c-finnhub', 'c-hn', 'c-poly'])
  })

  it('marks a connection whose secret will not open, and says which', async () => {
    const { connections, undecryptable } = await joinMobileConnections(docs, rows, new Set(['massive']), open)
    expect(connections).toHaveLength(1)
    expect(connections[0]).toMatchObject({ id: 'c-poly', venueId: 'massive', credentials: {}, credentialsUnavailable: true })
    expect(undecryptable).toEqual(['connection:c-poly'])
  })

  it('a keyless record is listed with empty credentials and no marker', async () => {
    const { connections } = await joinMobileConnections(docs, rows, new Set(['hackernews']), open)
    expect(connections[0]).toMatchObject({ id: 'c-hn', credentials: {} })
    expect(connections[0]?.credentialsUnavailable).toBeUndefined()
  })

  it('skips rows that are not connection docs', async () => {
    const { connections } = await joinMobileConnections(
      [{ doc_id: 'x', data: null }, { doc_id: 'y', data: { label: 'no venue' } }, { doc_id: 'z', data: [1] }],
      rows,
      new Set(),
      open
    )
    expect(connections).toEqual([])
  })
})
