// @vitest-environment node
//
// The venue context of a chat turn the server assembles for the mobile app.
//
// Why this exists: the app sends `turn` with no `providers`, and the route used to
// build its messages with none. The model was then told the account had nothing
// connected — whatever was connected — and never saw an `oanda` card or a single
// OANDA doc, so "EUR/USD live" asked from the phone came back as demo data. The first
// test pins that failure; the rest pin the fix.

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { briefText } from '~/codegen/brief'
import { messagesForTurn } from '../../server/utils/widgetTurn'
import { connectedVenueIdsFromDocs, turnVenueContext } from '../../server/utils/turnContext'

const DOCS = 'app/assets/connections/docs'

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : [relative(DOCS, path)]
  })
}

/** The bundled docs tree, read from disk the way the Nitro asset storage serves it. */
const deps = {
  listDocs: async () => walk(DOCS).sort(),
  loadBrief: async (path: string, max: number) => briefText(readFileSync(join(DOCS, path), 'utf8'), path, max)
}

function stableText(messages: ReturnType<typeof messagesForTurn>): string {
  const first = messages[0]!.content
  return Array.isArray(first) ? first.map((b) => (b as { text?: string }).text ?? '').join('') : String(first)
}

const REQUEST = 'fais moi un widget qui affiche le prix EUR/USD en direct'

describe('a mobile turn without venue context (the failure)', () => {
  it('tells the model nothing is connected and never names OANDA', () => {
    const stable = stableText(messagesForTurn({ text: REQUEST, singleFile: true }, {}))
    expect(stable).toContain('The user has no data connections connected yet')
    expect(stable).not.toMatch(/### oanda/)
  })
})

describe('turnVenueContext', () => {
  it('reads venue ids from connection docs, canonicalised and de-duplicated', () => {
    expect(connectedVenueIdsFromDocs([
      { data: { venueId: 'oanda' } },
      { data: { venueId: 'oanda' } },
      { data: { venueId: 'polygon_io' } },
      { data: null },
      { data: ['x'] }
    ])).toEqual(['oanda', 'massive'])
  })

  it('gives a connected OANDA its card, its brief and its doc tree', async () => {
    const context = await turnVenueContext(['oanda'], REQUEST, deps)
    const oanda = context.providers.find((p) => p.id === 'oanda')!
    expect(oanda.connected).toBe(true)
    expect(oanda.credentialed).toBe(true)
    expect(oanda.capabilities?.data).toBe(true)
    expect(oanda.environments).toEqual(['demo', 'live'])
    expect(oanda.brief).toBeTruthy()
    const index = context.docIndex.find((d) => d.id === 'oanda')
    expect(index?.paths).toContain('oanda/OANDA.md')
  })

  it('a keyed venue the user has not connected says so', async () => {
    const context = await turnVenueContext([], REQUEST, deps)
    const oanda = context.providers.find((p) => p.id === 'oanda')!
    expect(oanda.connected).toBe(false)
    expect(oanda.brief).toBeUndefined()
    // Keyless venues stay connected, as on the web (isVenueConnected).
    expect(context.providers.find((p) => p.id === 'binance')?.connected).toBe(true)
  })

  it('the assembled turn names OANDA as connected, with its card', async () => {
    const context = await turnVenueContext(['oanda'], REQUEST, deps)
    const stable = stableText(messagesForTurn({ text: REQUEST, singleFile: true }, {}, context))
    expect(stable).not.toContain('The user has no data connections connected yet')
    expect(stable).toContain('oanda (OANDA)')
    expect(stable).toMatch(/### oanda \(OANDA\) — CONNECTED/)
    expect(stable).toContain('oanda/OANDA.md')
  })

  it('a brief that cannot be read is left out, not fatal', async () => {
    const context = await turnVenueContext(['oanda'], REQUEST, {
      ...deps,
      loadBrief: async () => { throw new Error('asset storage down') }
    })
    expect(context.providers.find((p) => p.id === 'oanda')?.brief).toBeUndefined()
  })
})
