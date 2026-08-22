// @vitest-environment node
//
// The symbol parsers for the four non-market bot sources.
//
// These matter more than a parser usually does, because a "symbol" here is not a ticker
// anyone can eyeball — it is a currency pair whose ORDER decides which way the rate points,
// a coordinate pair, a magnitude filter, an article title. Getting one subtly wrong does
// not error: it returns a plausible series of the wrong thing, on a bot that runs unattended.

import { describe, it, expect } from 'vitest'
import { parseFxPair } from '~/connections/providers/frankfurter'
import { parseOpenMeteoSymbol, OPEN_METEO_VARIABLES } from '~/connections/providers/open-meteo'
import { parseQuakeSymbol } from '~/connections/providers/usgs-earthquake'
import { parsePageviewsSymbol } from '~/connections/providers/wikipedia'

describe('parseFxPair', () => {
  it('reads base then quote', () => {
    // EURUSD is "the price of one EUR in USD". Reversed, the request still succeeds and
    // charts the reciprocal — a wrong answer that looks entirely reasonable.
    expect(parseFxPair('EURUSD')).toEqual({ base: 'EUR', quote: 'USD' })
    expect(parseFxPair('USDJPY')).toEqual({ base: 'USD', quote: 'JPY' })
  })

  it('accepts the delimited and lowercase forms people actually type', () => {
    for (const s of ['EUR/USD', 'eur-usd', 'eur usd', 'EUR_USD']) {
      expect(parseFxPair(s), s).toEqual({ base: 'EUR', quote: 'USD' })
    }
  })

  it('rejects anything that is not two currency codes', () => {
    for (const s of ['', 'EUR', 'BTCUSD-PERP', 'EURUSDX', 'NOTAPAIR', '123456']) {
      expect(parseFxPair(s), s).toBeNull()
    }
  })

  it('accepts a crypto-LOOKING pair only as three-plus-three — the venue decides the rest', () => {
    // BTCUSD parses structurally; Frankfurter then answers with no rates and the adapter
    // says so, which is a better error than a parser guessing at intent.
    expect(parseFxPair('BTCUSD')).toEqual({ base: 'BTC', quote: 'USD' })
  })
})

describe('parseOpenMeteoSymbol', () => {
  it('reads lat,lon', () => {
    expect(parseOpenMeteoSymbol('40.42,-3.70')).toEqual({
      latitude: 40.42, longitude: -3.7, variable: 'temperature_2m'
    })
  })

  it('takes an optional variable suffix', () => {
    expect(parseOpenMeteoSymbol('51.51,-0.13:precipitation')?.variable).toBe('precipitation')
  })

  it('falls back to temperature for an unknown variable rather than failing', () => {
    // The variable is interpolated into a query string, so this is an allow-list, not a
    // passthrough — an unknown one must never reach the URL.
    expect(parseOpenMeteoSymbol('40.42,-3.70:rm -rf')?.variable).toBe('temperature_2m')
    expect(parseOpenMeteoSymbol('40.42,-3.70:humidity')?.variable).toBe('temperature_2m')
  })

  it('accepts every advertised variable', () => {
    for (const v of OPEN_METEO_VARIABLES) {
      expect(parseOpenMeteoSymbol(`0,0:${v}`)?.variable, v).toBe(v)
    }
  })

  it('rejects a place name — the adapter takes coordinates', () => {
    expect(parseOpenMeteoSymbol('Madrid')).toBeNull()
    expect(parseOpenMeteoSymbol('')).toBeNull()
  })

  it('rejects coordinates off the globe', () => {
    expect(parseOpenMeteoSymbol('91,0')).toBeNull()
    expect(parseOpenMeteoSymbol('0,181')).toBeNull()
    expect(parseOpenMeteoSymbol('-90.1,0')).toBeNull()
  })

  it('accepts the extremes', () => {
    expect(parseOpenMeteoSymbol('-90,-180')).toMatchObject({ latitude: -90, longitude: -180 })
    expect(parseOpenMeteoSymbol('90,180')).toMatchObject({ latitude: 90, longitude: 180 })
  })
})

describe('parseQuakeSymbol', () => {
  it('reads a magnitude floor', () => {
    expect(parseQuakeSymbol('M4.5')).toEqual({ minMagnitude: 4.5 })
    expect(parseQuakeSymbol('6')).toEqual({ minMagnitude: 6 })
  })

  it('defaults a bare "all" to a magnitude that is not a firehose', () => {
    // Worldwide with no floor is thousands of events a week; a default that large would
    // make the first bot someone builds useless.
    expect(parseQuakeSymbol('all')).toEqual({ minMagnitude: 4.5 })
    expect(parseQuakeSymbol('')).toEqual({ minMagnitude: 4.5 })
  })

  it('reads a region with an explicit radius', () => {
    expect(parseQuakeSymbol('M2.5@34.05,-118.24,300')).toEqual({
      minMagnitude: 2.5, latitude: 34.05, longitude: -118.24, radiusKm: 300
    })
  })

  it('defaults the radius when only a point is given', () => {
    expect(parseQuakeSymbol('M3@35,139')).toMatchObject({ radiusKm: 500 })
  })

  it('rejects junk and impossible coordinates', () => {
    for (const s of ['huge', 'M4.5@', 'M4.5@91,0', 'M4.5@0,181', 'M@34,-118']) {
      expect(parseQuakeSymbol(s), s).toBeNull()
    }
  })
})

describe('parsePageviewsSymbol', () => {
  it('defaults to English', () => {
    expect(parsePageviewsSymbol('Bitcoin')).toEqual({ lang: 'en', article: 'Bitcoin' })
  })

  it('takes a language prefix', () => {
    expect(parsePageviewsSymbol('es:Madrid')).toEqual({ lang: 'es', article: 'Madrid' })
    expect(parsePageviewsSymbol('DE:Berlin')).toEqual({ lang: 'de', article: 'Berlin' })
  })

  it('underscores spaces, because that is the API form and not what anyone types', () => {
    expect(parsePageviewsSymbol('Taylor Swift')?.article).toBe('Taylor_Swift')
    expect(parsePageviewsSymbol('es:Guerra Civil Española')?.article).toBe('Guerra_Civil_Española')
  })

  it('rejects an empty title', () => {
    expect(parsePageviewsSymbol('')).toBeNull()
    expect(parsePageviewsSymbol('   ')).toBeNull()
    expect(parsePageviewsSymbol('en:')).toBeNull()
  })

  it('does not mistake a colon inside a title for a language prefix', () => {
    // "Portal:Current events" is a real title, and the prefix is two-to-three letters —
    // so a longer namespace stays part of the article.
    expect(parsePageviewsSymbol('Portal:Current events')).toEqual({
      lang: 'en', article: 'Portal:Current_events'
    })
  })
})
