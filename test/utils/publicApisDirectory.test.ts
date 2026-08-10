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
import {
  countByCategory,
  filterPublicApis,
  findPublicApiByPin,
  isPublicApiPin,
  publicApiPinId,
  publicApiPinNote,
  type PublicApi
} from '~/connections/publicApiDirectory'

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

  // POPULAR_ENDPOINTS.md is HAND-AUTHORED and lives inside the generated docs tree.
  // The generator used to rmSync that whole directory, so regenerating the directory
  // silently deleted the curated shortlist — and the brief that points at it is
  // itself regenerated, so the pointer would vanish too. Both halves are guarded here
  // because the damage only shows up months later, on the next regeneration.
  it('keeps the curated shortlist, and the generator cannot delete it', () => {
    const brief = readFileSync(join(DOCS_DIR, 'PUBLIC_APIS.md'), 'utf8')
    const shortlist = readFileSync(join(DOCS_DIR, 'POPULAR_ENDPOINTS.md'), 'utf8')
    expect(shortlist.length).toBeGreaterThan(500)
    expect(brief).toContain('POPULAR_ENDPOINTS.md')

    const script = readFileSync(join(process.cwd(), 'scripts/generate-public-apis.mjs'), 'utf8')
    // It may clear the categories tree (stale categories must not linger) but never
    // the docs directory itself.
    expect(script).toContain("rmSync(join(DOCS_DIR, 'categories')")
    expect(script).not.toMatch(/rmSync\(\s*DOCS_DIR/)
    // ...and the brief it writes must keep carrying the pointer.
    expect(script).toContain('POPULAR_ENDPOINTS.md')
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

describe('public API directory filtering', () => {
  const apis: PublicApi[] = [
    { name: 'Cat Facts', description: 'Daily cat facts', url: 'https://a', category: 'animals', cors: 'no' },
    { name: 'Dog API', description: 'Random dog photos', url: 'https://b', category: 'animals', cors: 'yes' },
    { name: 'Nager.Date', description: 'Public holidays', url: 'https://c', category: 'calendar', cors: 'yes' },
    { name: 'Frankfurter', description: 'Exchange rates', url: 'https://d', category: 'currency', cors: 'unknown' }
  ]

  it('returns everything when nothing is selected', () => {
    expect(filterPublicApis(apis)).toHaveLength(4)
    expect(filterPublicApis(apis, {})).toHaveLength(4)
  })

  it('searches the description as well as the name', () => {
    // The useful words live in the description ("holidays", "exchange rates") —
    // a name-only search, which is what the venue catalog does, misses them.
    expect(filterPublicApis(apis, { search: 'holidays' }).map((a) => a.name)).toEqual(['Nager.Date'])
    expect(filterPublicApis(apis, { search: 'exchange' }).map((a) => a.name)).toEqual(['Frankfurter'])
    expect(filterPublicApis(apis, { search: 'cat' }).map((a) => a.name)).toEqual(['Cat Facts'])
  })

  it('matches case-insensitively', () => {
    expect(filterPublicApis(apis, { search: 'DOG' }).map((a) => a.name)).toEqual(['Dog API'])
  })

  it('filters by category and CORS, ANDing the two', () => {
    expect(filterPublicApis(apis, { categories: ['animals'] })).toHaveLength(2)
    expect(filterPublicApis(apis, { cors: ['yes'] }).map((a) => a.name)).toEqual(['Dog API', 'Nager.Date'])
    expect(filterPublicApis(apis, { categories: ['animals'], cors: ['yes'] }).map((a) => a.name)).toEqual([
      'Dog API'
    ])
  })

  it('counts an already-filtered list per category', () => {
    expect(countByCategory(apis)).toEqual({ animals: 2, calendar: 1, currency: 1 })
    expect(countByCategory(filterPublicApis(apis, { cors: ['yes'] }))).toEqual({ animals: 1, calendar: 1 })
  })

  // The composer pins connections by venue id, and a directory entry is not a venue —
  // so it is pinned under the venue that owns the directory. That keeps ONE flat
  // pinned list (already persisted and synced) and lets every consumer that only
  // knows venues ignore these ids instead of choking on them.
  describe('pinning one entry to a conversation', () => {
    const cat: PublicApi = {
      name: 'Cat Facts',
      description: 'Daily cat facts.',
      url: 'https://catfact.ninja/',
      category: 'animals',
      cors: 'no'
    }

    it('namespaces the id under the directory venue', () => {
      expect(publicApiPinId(cat)).toBe('public_apis:cat-facts@catfact.ninja')
      expect(isPublicApiPin(publicApiPinId(cat))).toBe(true)
      expect(isPublicApiPin('binance')).toBe(false)
    })

    it('is unaffected by punctuation in the name', () => {
      expect(publicApiPinId({ name: 'Nager.Date', url: 'https://date.nager.at/' }))
        .toBe('public_apis:nager-date@date.nager.at')
      expect(publicApiPinId({ name: '{JSON} Placeholder', url: 'https://www.example.com/x' }))
        .toBe('public_apis:json-placeholder@example.com')
    })

    // The upstream list carries eleven pairs of same-named, different APIs (two "Cat
    // Facts", two "SpaceX", two "QR code"…). Pinning by name alone made each pair one
    // pin: ticking one ticked the other, and the model got whichever docs link came
    // first in the file.
    it('tells two same-named APIs apart by their docs host', () => {
      const other: PublicApi = { ...cat, url: 'https://alexwohlbruck.github.io/cat-facts/' }
      expect(publicApiPinId(other)).not.toBe(publicApiPinId(cat))
      expect(findPublicApiByPin([cat, other], publicApiPinId(other))).toEqual(other)
    })

    it('finds the entry a pin points at, and survives one that has left the list', () => {
      expect(findPublicApiByPin([cat], 'public_apis:cat-facts@catfact.ninja')).toEqual(cat)
      // The directory is regenerated from an upstream list — entries do disappear.
      expect(findPublicApiByPin([cat], 'public_apis:gone@nowhere.dev')).toBeNull()
      expect(findPublicApiByPin([cat], 'binance')).toBeNull()
    })

    // What the model is told. The directory carries no endpoint, only a docs link,
    // so the note has to say that rather than imply an API surface.
    it('describes the entry with its docs link and how to call it', () => {
      const note = publicApiPinNote(cat)
      expect(note).toContain('Cat Facts')
      expect(note).toContain('Daily cat facts.')
      expect(note).toContain('https://catfact.ninja/')
      expect(note).toContain('ctx.data.http()')
    })

    it('gives every real directory entry a unique, resolvable pin', () => {
      const real = directory.apis as PublicApi[]
      const ids = real.map(publicApiPinId)
      expect(new Set(ids).size).toBe(ids.length)
      const sample = real[42]!
      expect(findPublicApiByPin(real, publicApiPinId(sample))).toEqual(sample)
    })
  })

  it('filters the real directory without dropping every result', () => {
    const real = directory.apis as PublicApi[]
    const weather = filterPublicApis(real, { search: 'weather' })
    expect(weather.length).toBeGreaterThan(0)
    const firstCategory = directory.categories[0]!.id
    expect(filterPublicApis(real, { categories: [firstCategory] })).toHaveLength(
      directory.categories[0]!.count
    )
  })
})
