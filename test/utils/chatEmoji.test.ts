// @vitest-environment node
// Stickers in the DM chat are just emoji-only message bodies, so `jumboBody` is
// the whole feature: it decides whether a message drops its bubble and gets
// painted large. Getting it wrong in either direction is visible — a plain "42"
// blown up to 40px, or a sticker stuck in a tiny slab — so the boundaries
// (digits, mixed text, ZWJ families, length) are pinned here.

import { describe, it, expect } from 'vitest'
import {
  EMOJI_GROUPS,
  QUICK_REACTIONS,
  STICKER_PACKS,
  JUMBO_MAX_GRAPHEMES,
  graphemeCount,
  jumboBody
} from '~/utils/community/chatEmoji'

describe('jumboBody', () => {
  it('accepts short emoji-only bodies, trimmed', () => {
    expect(jumboBody('😂')).toBe('😂')
    expect(jumboBody('🚀🌕')).toBe('🚀🌕')
    expect(jumboBody('  🥳🎉  ')).toBe('🥳🎉')
  })

  it('counts a ZWJ family or a flag as one glyph', () => {
    expect(jumboBody('👩‍❤️‍👨')).toBe('👩‍❤️‍👨')
    expect(jumboBody('🇪🇸')).toBe('🇪🇸')
  })

  it('rejects anything with non-emoji content', () => {
    expect(jumboBody('hello')).toBeNull()
    expect(jumboBody('🔥 nice')).toBeNull()
    expect(jumboBody('https://example.com')).toBeNull()
  })

  it('rejects bare digits — keycap components must not read as emoji', () => {
    expect(jumboBody('42')).toBeNull()
  })

  it('rejects empty or whitespace-only bodies', () => {
    expect(jumboBody('')).toBeNull()
    expect(jumboBody('   ')).toBeNull()
  })

  it('rejects a wall of emoji longer than the jumbo cap', () => {
    expect(jumboBody('😀'.repeat(JUMBO_MAX_GRAPHEMES))).not.toBeNull()
    expect(jumboBody('😀'.repeat(JUMBO_MAX_GRAPHEMES + 1))).toBeNull()
  })
})

describe('catalogue', () => {
  it('every sticker is short enough to actually render jumbo', () => {
    for (const pack of STICKER_PACKS) {
      for (const sticker of pack.stickers) {
        expect(graphemeCount(sticker), sticker).toBeLessThanOrEqual(JUMBO_MAX_GRAPHEMES)
        expect(jumboBody(sticker), sticker).toBe(sticker)
      }
    }
  })

  it('is a full Unicode keyboard, not a curated handful', () => {
    const count = (id: string) => EMOJI_GROUPS.find((g) => g.id === id)?.emojis.length ?? 0
    // Unicode 17.0 RGI minus skin-tone variants. Flags stay the ISO country list.
    expect(count('smileys')).toBeGreaterThan(120)
    expect(count('gestures')).toBeGreaterThan(50)
    expect(count('people')).toBeGreaterThan(250)
    expect(count('hearts')).toBeGreaterThan(30)
    expect(count('animals')).toBeGreaterThan(120)
    expect(count('nature')).toBeGreaterThan(20)
    expect(count('food')).toBeGreaterThan(120)
    expect(count('activity')).toBeGreaterThan(40)
    expect(count('games')).toBeGreaterThan(25)
    expect(count('travel')).toBeGreaterThan(120)
    expect(count('weather')).toBeGreaterThan(60)
    expect(count('clothing')).toBeGreaterThan(40)
    expect(count('music')).toBeGreaterThan(25)
    expect(count('objects')).toBeGreaterThan(160)
    expect(count('symbols')).toBeGreaterThan(200)
  })

  it('has no duplicate entries within a group or pack', () => {
    for (const group of EMOJI_GROUPS) {
      expect(new Set(group.emojis).size, group.id).toBe(group.emojis.length)
    }
    for (const pack of STICKER_PACKS) {
      expect(new Set(pack.stickers).size, pack.id).toBe(pack.stickers.length)
    }
  })

  it('exposes distinct quick reactions', () => {
    expect(new Set(QUICK_REACTIONS).size).toBe(QUICK_REACTIONS.length)
  })

  it('lists one flag per ISO country, in the same order as the profile list', async () => {
    const { COUNTRIES, countryFlagEmoji } = await import('~/utils/profile/country')
    const flags = EMOJI_GROUPS.find((g) => g.id === 'flags')
    expect(flags?.emojis).toEqual(COUNTRIES.map(([code]) => countryFlagEmoji(code)))
  })
})
