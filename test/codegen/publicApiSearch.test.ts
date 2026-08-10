// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  MAX_API_SEARCH_RESULTS,
  formatApiSearchResults,
  searchPublicApis
} from '~/codegen/publicApiSearch'
import { briefText } from '~/codegen/brief'
import type { PublicApi } from '~/connections/publicApiDirectory'

const api = (p: Partial<PublicApi> & { name: string }): PublicApi => ({
  description: '',
  url: 'https://example.com/docs',
  category: 'Test',
  cors: 'unknown',
  ...p
})

describe('searchPublicApis', () => {
  const apis = [
    api({ name: 'Open-Meteo', description: 'Free weather forecast APIs', category: 'Weather' }),
    api({ name: 'USGS', description: 'Earthquake catalogue and feeds', category: 'Science' }),
    api({ name: 'WorldTides', description: 'Tide heights and extremes', category: 'Environment' })
  ]

  // The whole reason the tool exists: "tide" is not guessable from the 47 category
  // names, so a category-first search would never reach WorldTides.
  it('matches the description, not just the name', () => {
    expect(searchPublicApis(apis, 'tide').map((a) => a.name)).toEqual(['WorldTides'])
    expect(searchPublicApis(apis, 'earthquake').map((a) => a.name)).toEqual(['USGS'])
  })

  it('is case-insensitive and matches on the name too', () => {
    expect(searchPublicApis(apis, 'OPEN-METEO').map((a) => a.name)).toEqual(['Open-Meteo'])
  })

  it('returns nothing for an empty query rather than the whole directory', () => {
    expect(searchPublicApis(apis, '   ')).toEqual([])
  })
})

describe('formatApiSearchResults', () => {
  it('names the docs link and says it is not an endpoint', () => {
    const out = formatApiSearchResults('tide', [
      api({ name: 'WorldTides', description: 'Tide heights.', url: 'https://worldtides.info/api' })
    ])
    expect(out).toContain('WorldTides')
    expect(out).toContain('https://worldtides.info/api')
    expect(out).toContain('DOCUMENTATION pages, not endpoints')
    expect(out).toContain('probe_url')
  })

  it('caps the list and reports the overflow so the model narrows instead of assuming', () => {
    const many = Array.from({ length: MAX_API_SEARCH_RESULTS + 7 }, (_, i) =>
      api({ name: `Api ${i}`, description: 'data data' })
    )
    const out = formatApiSearchResults('data', many)
    expect(out).toContain(`${many.length} keyless https APIs match`)
    expect(out).toContain(`showing ${MAX_API_SEARCH_RESULTS}`)
    expect(out).toContain('7 more match')
    expect(out.match(/^- /gm) ?? []).toHaveLength(MAX_API_SEARCH_RESULTS)
  })

  it('sends the model down the ladder on a miss instead of leaving it stuck', () => {
    const out = formatApiSearchResults('nonesuch', [])
    expect(out).toContain('No keyless API in the directory matches')
    expect(out).toContain('wikidata')
  })
})

describe('briefText', () => {
  it('leaves a short brief untouched', () => {
    expect(briefText('  short doc  ', 'oanda/OANDA.md', 3000)).toBe('short doc')
  })

  // A bare "…(truncated)" told the model something was missing but not how to get it.
  it('names the get_venue_doc path when it truncates', () => {
    const out = briefText('x'.repeat(5000), 'oanda/OANDA.md', 3000)
    expect(out).toContain("get_venue_doc('oanda/OANDA.md')")
    expect(out).toContain('first 3000 characters')
    expect(out.startsWith('x'.repeat(3000))).toBe(true)
  })
})

// The tool's premise is that the directory is big enough to need searching and that
// its entries carry the fields the formatter prints. Read the real generated asset.
describe('the generated directory backs the tool', () => {
  it('carries hundreds of entries with name, description, url and category', () => {
    const raw = readFileSync(
      join(process.cwd(), 'app/assets/connections/public_apis_directory.json'),
      'utf8'
    )
    const dir = JSON.parse(raw) as {
      count: number
      apis: PublicApi[]
      categories: unknown[]
      criteria: { auth: string; https: boolean }
    }
    expect(dir.apis.length).toBeGreaterThan(500)
    expect(dir.apis.length).toBe(dir.count)
    expect(dir.categories.length).toBeGreaterThan(30)
    // The https/no-auth guarantee is about the API itself; `url` is a documentation
    // homepage and 15 of those are plain http, which is exactly why the formatter
    // tells the model to derive the endpoint rather than call this link.
    expect(dir.criteria).toEqual({ auth: 'none', https: true })
    for (const a of dir.apis) {
      expect(typeof a.name).toBe('string')
      expect(typeof a.description).toBe('string')
      expect(a.url).toMatch(/^https?:\/\//)
      expect(typeof a.category).toBe('string')
    }
    // A representative real lookup: the directory must actually answer a topic query.
    expect(searchPublicApis(dir.apis, 'weather').length).toBeGreaterThan(0)
  })
})
