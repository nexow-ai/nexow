// @vitest-environment node
//
// Input validation + upstream URL building for ctx.map's two PLACE-shaped surfaces:
// Street View imagery (server/api/maps/streetview.get.ts) and geocoding
// (server/api/maps/geocode.get.ts). Sibling of mapTileAccess.test.ts, and the same
// posture: the upstream host is never attacker-chosen, so there is no SSRF boundary to
// test — what matters is that every widget-supplied number is bounds-checked before it
// can reach a METERED vendor API the platform pays for, and that the geocoder's
// response is reduced to a flat shape a widget can read without crashing on the empty
// case.

import { describe, it, expect } from 'vitest'

import { MapTileError } from '~/../server/utils/mapTileAccess'
import {
  buildGeocodeUrl,
  buildStreetViewMetaUrl,
  buildStreetViewUrl,
  normalizeGeocodeResponse,
  parseGeocodeQuery,
  parseLatLng,
  parseStreetViewParams
} from '~/../server/utils/mapPlacesAccess'

describe('parseLatLng', () => {
  it('accepts a valid coordinate', () => {
    expect(parseLatLng({ lat: '51.5074', lng: '-0.1278' })).toEqual({ lat: 51.5074, lng: -0.1278 })
  })

  it('rejects an out-of-range or non-numeric coordinate', () => {
    expect(() => parseLatLng({ lat: '91', lng: '0' })).toThrow(MapTileError)
    expect(() => parseLatLng({ lat: '0', lng: '181' })).toThrow(MapTileError)
    expect(() => parseLatLng({ lat: 'nope', lng: '0' })).toThrow(MapTileError)
    expect(() => parseLatLng({})).toThrow(MapTileError)
  })
})

describe('parseStreetViewParams', () => {
  it('defaults everything a widget did not specify', () => {
    const p = parseStreetViewParams({ lat: '40.4168', lng: '-3.7038' })
    expect(p).toMatchObject({ lat: 40.4168, lng: -3.7038, pitch: 0, fov: 90, width: 480, height: 300 })
  })

  it('leaves heading undefined unless the widget chose one', () => {
    // Defaulting it to 0 would mean due north, which points most panoramas at a wall;
    // omitting it lets the provider aim the camera AT the requested coordinate.
    expect(parseStreetViewParams({ lat: '0', lng: '0' }).heading).toBeUndefined()
    expect(parseStreetViewParams({ lat: '0', lng: '0', heading: '270' }).heading).toBe(270)
  })

  it('bounds-checks every number before it reaches a metered API', () => {
    expect(() => parseStreetViewParams({ lat: '0', lng: '0', pitch: '120' })).toThrow(MapTileError)
    expect(() => parseStreetViewParams({ lat: '0', lng: '0', fov: '5' })).toThrow(MapTileError)
    expect(() => parseStreetViewParams({ lat: '0', lng: '0', heading: '400' })).toThrow(MapTileError)
    // 640 is the provider's own ceiling — asking for more just wastes a billed call.
    expect(() => parseStreetViewParams({ lat: '0', lng: '0', w: '4096' })).toThrow(MapTileError)
    expect(() => parseStreetViewParams({ lat: '0', lng: '0', h: '0' })).toThrow(MapTileError)
  })
})

describe('buildStreetViewUrl / buildStreetViewMetaUrl', () => {
  it('builds the image URL with the key and size encoded', () => {
    const url = new URL(buildStreetViewUrl(parseStreetViewParams({ lat: '40', lng: '-3', w: '320', h: '200' }), 'k e y'))
    expect(url.origin + url.pathname).toBe('https://maps.googleapis.com/maps/api/streetview')
    expect(url.searchParams.get('size')).toBe('320x200')
    expect(url.searchParams.get('location')).toBe('40,-3')
    expect(url.searchParams.get('key')).toBe('k e y')
    expect(url.searchParams.get('heading')).toBeNull()
  })

  it('omits heading from the URL entirely when none was chosen', () => {
    const withHeading = buildStreetViewUrl(parseStreetViewParams({ lat: '40', lng: '-3', heading: '90' }), 'k')
    expect(new URL(withHeading).searchParams.get('heading')).toBe('90')
  })

  it('builds the metadata URL — the free coverage check', () => {
    const url = new URL(buildStreetViewMetaUrl(40, -3, 'k'))
    expect(url.pathname).toBe('/maps/api/streetview/metadata')
    expect(url.searchParams.get('location')).toBe('40,-3')
  })
})

describe('parseGeocodeQuery', () => {
  it('accepts a forward query', () => {
    expect(parseGeocodeQuery({ q: '  10 Downing Street  ' })).toEqual({ q: '10 Downing Street' })
  })

  it('accepts a reverse lookup', () => {
    expect(parseGeocodeQuery({ lat: '51.5', lng: '-0.12' })).toEqual({ lat: 51.5, lng: -0.12 })
  })

  it('refuses both at once, and neither', () => {
    expect(() => parseGeocodeQuery({ q: 'x', lat: '1', lng: '2' })).toThrow(MapTileError)
    expect(() => parseGeocodeQuery({})).toThrow(MapTileError)
  })

  it('refuses an absurdly long query rather than forwarding it', () => {
    expect(() => parseGeocodeQuery({ q: 'x'.repeat(400) })).toThrow(MapTileError)
  })
})

describe('buildGeocodeUrl', () => {
  it('uses address for a forward lookup and latlng for a reverse one', () => {
    expect(new URL(buildGeocodeUrl({ q: 'Madrid' }, 'k')).searchParams.get('address')).toBe('Madrid')
    expect(new URL(buildGeocodeUrl({ lat: 40, lng: -3 }, 'k')).searchParams.get('latlng')).toBe('40,-3')
  })
})

describe('normalizeGeocodeResponse', () => {
  const ok = {
    status: 'OK',
    results: [{
      formatted_address: '10 Downing St, London SW1A 2AA, UK',
      place_id: 'ChIJ',
      types: ['street_address'],
      geometry: { location: { lat: 51.5034, lng: -0.1276 }, location_type: 'ROOFTOP' }
    }]
  }

  it('flattens the payload to the fields a widget actually plots', () => {
    expect(normalizeGeocodeResponse(ok)).toEqual([{
      formattedAddress: '10 Downing St, London SW1A 2AA, UK',
      lat: 51.5034,
      lng: -0.1276,
      types: ['street_address'],
      placeId: 'ChIJ',
      precision: 'ROOFTOP'
    }])
  })

  it('passes precision through so a widget can tell a rooftop pin from a region centroid', () => {
    const approx = { ...ok, results: [{ ...ok.results[0], geometry: { location: { lat: 1, lng: 2 }, location_type: 'APPROXIMATE' } }] }
    expect(normalizeGeocodeResponse(approx)[0]!.precision).toBe('APPROXIMATE')
  })

  it('treats ZERO_RESULTS as an empty answer, not an error', () => {
    // "No such place" is an ordinary outcome — throwing would make a widget render an
    // error where it should render "not found".
    expect(normalizeGeocodeResponse({ status: 'ZERO_RESULTS' })).toEqual([])
  })

  it('throws on a genuine upstream refusal, carrying the reason', () => {
    expect(() => normalizeGeocodeResponse({ status: 'REQUEST_DENIED', error_message: 'API not enabled' }))
      .toThrow(/API not enabled/)
  })

  it('skips a result with no usable coordinate rather than emitting NaN', () => {
    const partial = { status: 'OK', results: [{ formatted_address: 'x', geometry: {} }, ok.results[0]] }
    expect(normalizeGeocodeResponse(partial)).toHaveLength(1)
  })
})
