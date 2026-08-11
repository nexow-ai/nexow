// @vitest-environment node
//
// The venue set behind the widget chat's cacheable prefix.
//
// The briefs and doc index in a turn's `stable` block are chosen by a relevance match
// over the user's message AND the current module — both of which change every turn. Left
// alone that set moves for reasons unrelated to what the user connected (most reliably
// on turn 2, when a widget first HAS code to match against), and every move re-writes
// ~112KB of prompt at the 1.25x cache-write rate to build an entry the next turn misses
// just as badly. Grow-only is what makes the prefix hold still.

import { describe, it, expect, beforeEach } from 'vitest'
import { widenContextVenues, clearContextVenues } from '~/composables/widgets/useWidgetChat'

describe('widenContextVenues', () => {
  beforeEach(() => {
    clearContextVenues('w1')
    clearContextVenues('w2')
  })

  it('never drops a venue a later turn stopped matching', () => {
    expect(widenContextVenues('w1', ['open_meteo'])).toEqual(['open_meteo'])
    // Turn 2: "make the font bigger" — the weather venue no longer matches at all.
    expect(widenContextVenues('w1', [])).toEqual(['open_meteo'])
  })

  it('widens when the conversation genuinely reaches for something new', () => {
    widenContextVenues('w1', ['open_meteo'])
    expect(widenContextVenues('w1', ['binance'])).toEqual(['binance', 'open_meteo'])
  })

  it('returns a stable ORDER, so the same set is the same bytes', () => {
    widenContextVenues('w1', ['kraken', 'binance'])
    widenContextVenues('w2', ['binance', 'kraken'])
    expect(widenContextVenues('w1', [])).toEqual(widenContextVenues('w2', []))
  })

  it('de-duplicates rather than growing on repeat turns', () => {
    widenContextVenues('w1', ['binance', 'binance'])
    expect(widenContextVenues('w1', ['binance'])).toEqual(['binance'])
  })

  it('keeps widgets apart', () => {
    widenContextVenues('w1', ['oanda'])
    expect(widenContextVenues('w2', ['binance'])).toEqual(['binance'])
  })

  it('forgets everything on reset, so a fresh conversation starts narrow', () => {
    widenContextVenues('w1', ['oanda', 'binance'])
    clearContextVenues('w1')
    expect(widenContextVenues('w1', ['open_meteo'])).toEqual(['open_meteo'])
  })
})
