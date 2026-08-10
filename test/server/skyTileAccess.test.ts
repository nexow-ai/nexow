// @vitest-environment node
//
// Path validation for the HiPS sky-survey proxy (server/api/maps/sky/[...path].get.ts).
//
// Unlike the Earth tile proxy, this one passes a PATH through to a fixed upstream
// rather than assembling one from validated numbers — HiPS addresses tiles by HEALPix
// order + pixel index, which does not translate to {z}/{x}/{y}. That makes the path
// allow-list the whole boundary: it is what keeps a passthrough from becoming a way to
// fetch arbitrary files from someone else's host. These cases are the boundary.

import { describe, it, expect } from 'vitest'

import { MapTileError } from '~/../server/utils/mapTileAccess'
import {
  SKY_SURVEYS,
  buildSkyUpstreamUrl,
  parseSkyPath,
  skyAttribution
} from '~/../server/utils/skyTileAccess'

const seg = (s: string) => s.split('/').filter(Boolean)

describe('parseSkyPath', () => {
  it('accepts the four resources a HiPS client actually needs', () => {
    expect(parseSkyPath(seg('dss/properties')).rest).toBe('properties')
    // Capital M — the lowercase spelling 404s upstream.
    expect(parseSkyPath(seg('dss/Moc.fits')).rest).toBe('Moc.fits')
    expect(parseSkyPath(seg('dss/Norder3/Allsky.jpg')).rest).toBe('Norder3/Allsky.jpg')
    expect(parseSkyPath(seg('dss/Norder6/Dir10000/Npix10001.jpg')).rest).toBe('Norder6/Dir10000/Npix10001.jpg')
  })

  it('accepts every advertised survey id', () => {
    for (const id of Object.keys(SKY_SURVEYS)) {
      expect(parseSkyPath(seg(`${id}/properties`)).survey).toBe(id)
    }
  })

  it('rejects an unknown survey rather than passing it upstream', () => {
    expect(() => parseSkyPath(seg('bogus/properties'))).toThrow(MapTileError)
    expect(() => parseSkyPath([])).toThrow(MapTileError)
  })

  it('rejects traversal in every shape', () => {
    // Verified live against the route too: encoded, raw, and absolute-url forms all 400.
    expect(() => parseSkyPath(seg('dss/../../etc/passwd'))).toThrow(MapTileError)
    expect(() => parseSkyPath(['dss', '..', '..', 'properties'])).toThrow(MapTileError)
    expect(() => parseSkyPath(seg('dss/https:/evil.example/x.jpg'))).toThrow(MapTileError)
  })

  it('rejects anything outside the four known resource shapes', () => {
    expect(() => parseSkyPath(seg('dss/secrets.txt'))).toThrow(MapTileError)
    expect(() => parseSkyPath(seg('dss/Norder3/Dir0/Npix100.php'))).toThrow(MapTileError)
    expect(() => parseSkyPath(seg('dss/Norder3/Dir0/Npixabc.jpg'))).toThrow(MapTileError)
    // Bounded digit counts — an absurd order is not a real HiPS resource.
    expect(() => parseSkyPath(seg('dss/Norder999/Dir0/Npix1.jpg'))).toThrow(MapTileError)
  })
})

describe('buildSkyUpstreamUrl', () => {
  it('resolves our short id to the survey path on the fixed CDS host', () => {
    expect(buildSkyUpstreamUrl(parseSkyPath(seg('dss/Norder3/Dir0/Npix100.jpg'))))
      .toBe('https://alasky.u-strasbg.fr/DSS/DSSColor/Norder3/Dir0/Npix100.jpg')
    expect(buildSkyUpstreamUrl(parseSkyPath(seg('2mass/properties'))))
      .toBe('https://alasky.u-strasbg.fr/2MASS/Color/properties')
  })

  it('always targets the one upstream host, whatever was requested', () => {
    for (const id of Object.keys(SKY_SURVEYS)) {
      expect(buildSkyUpstreamUrl(parseSkyPath(seg(`${id}/properties`))))
        .toMatch(/^https:\/\/alasky\.u-strasbg\.fr\//)
    }
  })
})

describe('skyAttribution', () => {
  it('credits each survey, never Google', () => {
    expect(skyAttribution('dss')).toMatch(/CDS/)
    expect(skyAttribution('wise')).toMatch(/NASA/)
    expect(skyAttribution('dss')).not.toMatch(/Google/)
  })

  it('falls back to a generic CDS credit for an unknown id', () => {
    expect(skyAttribution('nope')).toMatch(/CDS/)
  })
})
