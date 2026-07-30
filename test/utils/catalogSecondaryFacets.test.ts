// The secondary catalog facets — connectivity + region. connections_meta has
// declared these in filter_model.secondary_facets since the schema was written,
// but nothing consumed them until the catalog UI grew the two filter groups.

import { describe, it, expect } from 'vitest'
import {
  CONNECTIVITY_TYPES,
  REGIONS,
  filterCatalog,
  getCatalog,
  getVenue,
  tabSecondaryFacets,
  validConnectivityFor,
  validRegionsFor
} from '~/connections/connectionCatalog'

describe('connectivity + region facets', () => {
  it('builds both vocabularies with a label and a description', () => {
    expect(CONNECTIVITY_TYPES.length).toBeGreaterThan(1)
    expect(REGIONS.length).toBeGreaterThan(1)
    for (const entry of [...CONNECTIVITY_TYPES, ...REGIONS]) {
      expect(entry.label).toBeTruthy()
      expect(entry.description).toBeTruthy()
    }
    // Acronyms keep their conventional casing rather than prettyLabel's Title Case.
    expect(CONNECTIVITY_TYPES.find((c) => c.id === 'rest')?.label).toBe('REST')
    expect(CONNECTIVITY_TYPES.find((c) => c.id === 'websocket')?.label).toBe('WebSocket')
    expect(REGIONS.find((r) => r.id === 'global_ex_us')?.label).toBe('Global ex-US')
  })

  it('covers every value the venue catalog actually uses', () => {
    // A venue carrying a transport/region absent from the vocabulary would be
    // unreachable by that filter and silently missing from its chip's count.
    const knownConn = new Set(CONNECTIVITY_TYPES.map((c) => c.id))
    const knownRegion = new Set(REGIONS.map((r) => r.id))
    for (const venue of getCatalog()) {
      for (const c of venue.connectivity) expect(knownConn).toContain(c)
      for (const r of venue.region) expect(knownRegion).toContain(r)
    }
  })

  it('filters venues by transport, matching ANY selected value', () => {
    const ws = filterCatalog({ connectivity: ['websocket'] })
    expect(ws.length).toBeGreaterThan(0)
    expect(ws.every((v) => v.connectivity.includes('websocket'))).toBe(true)

    const sql = filterCatalog({ connectivity: ['sql'] })
    expect(sql.every((v) => v.kind === 'db')).toBe(true)

    const either = filterCatalog({ connectivity: ['websocket', 'sql'] })
    expect(either.length).toBe(new Set([...ws, ...sql]).size)
  })

  it('filters venues by region', () => {
    const us = filterCatalog({ regions: ['US'] })
    expect(us.length).toBeGreaterThan(0)
    expect(us.every((v) => v.region.includes('US'))).toBe(true)
    expect(filterCatalog({ regions: ['on_chain'] }).every((v) => v.region.includes('on_chain'))).toBe(true)
  })

  it('composes with the primary facets instead of replacing them', () => {
    const wsTrading = filterCatalog({ capabilities: ['trading'], connectivity: ['websocket'] })
    expect(wsTrading.length).toBeGreaterThan(0)
    for (const v of wsTrading) {
      expect(v.capabilities).toContain('trading')
      expect(v.connectivity).toContain('websocket')
    }
  })

  it('offers a tab only the facet values that can split it', () => {
    // Every database venue is `global`, so a region chip there filters nothing —
    // the UI hides the group rather than showing a lone dead option.
    expect(tabSecondaryFacets('data').regions).toEqual([])
    expect(tabSecondaryFacets('data').connectivity.length).toBeGreaterThan(1)
    // Finance spans several jurisdictions and transports.
    const finance = tabSecondaryFacets('finance')
    expect(finance.regions.length).toBeGreaterThan(1)
    expect(finance.connectivity.length).toBeGreaterThan(1)
    for (const r of finance.regions) {
      expect(filterCatalog({ tab: 'finance', regions: [r.id] }).length).toBeGreaterThan(0)
    }
  })

  it('reports only options that still have a match', () => {
    const valid = validConnectivityFor({ tab: 'finance', capabilities: ['trading'] })
    for (const id of valid) {
      expect(filterCatalog({ tab: 'finance', capabilities: ['trading'], connectivity: [id] }).length)
        .toBeGreaterThan(0)
    }
    // A transport no tradeable venue speaks must not be offered as selectable.
    expect(valid.has('sql')).toBe(false)

    const regions = validRegionsFor({ tab: 'finance', regions: [] })
    expect(regions.size).toBeGreaterThan(1)
  })
})

describe('the APIs tab', () => {
  it('contains the directory venue and nothing else', () => {
    const apis = filterCatalog({ tab: 'apis' })
    expect(apis.map((v) => v.id)).toEqual(['public_apis'])
  })

  it('keeps the directory venue on the Services tab too', () => {
    // It is a real service connector as well as the directory's owner — the APIs
    // tab is an extra home for it, not a move.
    expect(filterCatalog({ tab: 'services' }).some((v) => v.id === 'public_apis')).toBe(true)
    expect(getVenue('public_apis')?.kind).toBe('service')
  })

  it('has no venue-type or capability facets to offer', () => {
    expect(tabSecondaryFacets('apis').regions).toEqual([])
    expect(tabSecondaryFacets('apis').connectivity).toEqual([])
  })
})
