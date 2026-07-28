// The Public APIs directory connector: one keyless service venue standing in for
// every no-auth https API in the community public-apis list. These tests pin the
// three artifacts the generator (scripts/generate-public-apis.mjs) must keep in
// sync: the directory JSON, the per-category docs tree, and the catalog venue.

import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import directory from '~/assets/connections/public_apis_directory.json'
import { getVenue, venueMatchesQuery } from '~/connections/connectionCatalog'
import { PROVIDERS } from '~/connections/providers'

const DOCS_DIR = join(process.cwd(), 'app/assets/connections/docs/public_apis')

describe('public APIs directory', () => {
  it('holds only keyless https APIs with complete fields', () => {
    expect(directory.criteria).toEqual({ auth: 'none', https: true })
    expect(directory.apis.length).toBeGreaterThan(600)
    expect(directory.count).toBe(directory.apis.length)
    for (const api of directory.apis) {
      expect(api.name).toBeTruthy()
      expect(api.description).toBeTruthy()
      expect(api.category).toBeTruthy()
      // The url is the DOCS link (a few are http); the API itself is https-vetted.
      expect(api.url).toMatch(/^https?:\/\//)
      expect(['yes', 'no', 'unknown']).toContain(api.cors)
    }
  })

  it('category index matches the APIs and their counts', () => {
    const ids = directory.categories.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    const byCategory = new Map<string, number>()
    for (const api of directory.apis) {
      byCategory.set(api.category, (byCategory.get(api.category) ?? 0) + 1)
    }
    expect(new Map(directory.categories.map((c) => [c.id, c.count]))).toEqual(byCategory)
  })

  it('ships one reference doc per category plus the brief', () => {
    const files = readdirSync(join(DOCS_DIR, 'categories'))
    expect(new Set(files)).toEqual(new Set(directory.categories.map((c) => `${c.id}.md`)))
    // The overview is the venue's docs[0] brief — it must fit under the loadBrief
    // cap so codegen always sees the FULL category index, never a truncation.
    const brief = readFileSync(join(DOCS_DIR, 'PUBLIC_APIS.md'), 'utf8')
    expect(brief.length).toBeLessThanOrEqual(3000)
    for (const cat of directory.categories) {
      expect(brief).toContain(`${cat.id} (${cat.count})`)
    }
  })

  it('registers the venue as an available keyless service', () => {
    const venue = getVenue('public_apis')
    expect(venue?.available).toBe(true)
    expect(venue?.kind).toBe('service')
    expect(venue?.capabilities).toEqual(['open_data'])
    expect(venue?.auth.fields).toEqual([])
    expect(venue?.docs[0]).toBe('public_apis/PUBLIC_APIS.md')
    expect(PROVIDERS.public_apis?.requiresKey).toBe(false)
  })

  it('venue keywords pull the brief for directory-flavoured prompts', () => {
    expect(venueMatchesQuery('public_apis', 'show me random dog facts')).toBe(true)
    expect(venueMatchesQuery('public_apis', 'upcoming public holidays in Spain')).toBe(true)
    expect(venueMatchesQuery('public_apis', 'a widget from any public api')).toBe(true)
    expect(venueMatchesQuery('public_apis', 'my open positions and pnl')).toBe(false)
  })
})
