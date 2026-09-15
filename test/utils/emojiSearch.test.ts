// @vitest-environment node
// The picker grid has no names on the buttons, so search is the only way to
// ask for "fire" or "chart" and land on the glyph. These cases pin the query
// rules: an empty / one-letter text query is "not searching", a name hits the
// keyword list (not the whole group), a group label still opens that group,
// and a sticker follows any of its constituent emoji.

import { describe, it, expect } from 'vitest'
import { EMOJI_GROUPS } from '~/utils/community/chatEmoji'
import { indexedEmojis, searchEmojiCatalogue } from '~/utils/community/emojiSearch'

const labels = {
  groups: {
    smileys: 'Smileys',
    gestures: 'Gestures',
    people: 'People',
    hearts: 'Hearts',
    animals: 'Animals',
    nature: 'Nature',
    food: 'Food & drink',
    activity: 'Activity',
    games: 'Games',
    travel: 'Travel & places',
    weather: 'Weather',
    clothing: 'Clothing',
    music: 'Music',
    objects: 'Objects',
    markets: 'Markets',
    symbols: 'Symbols',
    flags: 'Flags'
  },
  packs: {
    reactions: 'Reactions',
    markets: 'Markets',
    vibes: 'Vibes',
    love: 'Love'
  }
}

describe('searchEmojiCatalogue', () => {
  it('indexes every catalogue glyph so a new group cannot silently drop out', () => {
    const indexed = new Set(indexedEmojis())
    for (const group of EMOJI_GROUPS) {
      for (const emoji of group.emojis) {
        expect(indexed.has(emoji), emoji).toBe(true)
      }
    }
  })

  it('treats a blank query as not searching', () => {
    expect(searchEmojiCatalogue('')).toBeNull()
    expect(searchEmojiCatalogue('   ')).toBeNull()
  })

  it('ignores a single letter so "a" does not dump the catalogue', () => {
    expect(searchEmojiCatalogue('a', { labels })?.emojis).toEqual([])
  })

  it('finds a named emoji without dragging its whole group along', () => {
    const hits = searchEmojiCatalogue('fire', { labels })
    expect(hits?.emojis).toContain('🔥')
    expect(hits?.emojis.length).toBeLessThan(8)
    expect(hits?.emojis).not.toContain('❤️')
  })

  it('finds market charts by name', () => {
    const hits = searchEmojiCatalogue('chart', { labels })
    expect(hits?.emojis).toEqual(expect.arrayContaining(['📈', '📉', '📊']))
    expect(hits?.emojis).not.toContain('🚀')
  })

  it('matches a pasted glyph', () => {
    expect(searchEmojiCatalogue('📈', { labels })?.emojis).toContain('📈')
  })

  it('opens a group from its localized label', () => {
    const hits = searchEmojiCatalogue('hearts', { labels })
    expect(hits?.emojis).toContain('❤️')
    expect(hits?.emojis.length).toBeGreaterThan(10)
  })

  it('follows a sticker when a constituent emoji matches', () => {
    const hits = searchEmojiCatalogue('rocket', { stickers: true, labels })
    expect(hits?.emojis).toContain('🚀')
    expect(hits?.stickers).toContain('🚀🌕')
  })

  it('hides stickers when the caller did not ask for them', () => {
    const hits = searchEmojiCatalogue('rocket', { stickers: false, labels })
    expect(hits?.stickers).toEqual([])
  })

  it('finds a country flag by name without dumping every other flag', () => {
    const hits = searchEmojiCatalogue('spain', { labels })
    expect(hits?.emojis).toContain('🇪🇸')
    expect(hits?.emojis).not.toContain('🇺🇸')
  })

  it('treats a two-letter query as an ISO code, not a substring', () => {
    const hits = searchEmojiCatalogue('us', { labels })
    expect(hits?.emojis).toContain('🇺🇸')
    expect(hits?.emojis).not.toContain('🇦🇺')
  })
})
