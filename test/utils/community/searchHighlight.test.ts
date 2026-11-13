// Search results show WHY they matched. The helpers are pure: segments, never HTML,
// so nothing a user wrote is ever parsed as markup.
import { describe, it, expect } from 'vitest'
import { excerptAround, highlightSegments, pushRecentSearch, queryTerms } from '~/utils/community/searchHighlight'

describe('queryTerms', () => {
  it('drops @ / # sigils and words too short to mark, longest first', () => {
    expect(queryTerms('@ada #btc a')).toEqual(['ada', 'btc'])
    expect(queryTerms('bit bitcoin')).toEqual(['bitcoin', 'bit'])
  })
})

describe('highlightSegments', () => {
  it('marks every case-insensitive hit and keeps the rest as text', () => {
    expect(highlightSegments('Bitcoin and bit', 'bit')).toEqual([
      { text: 'Bit', hit: true },
      { text: 'coin and ', hit: false },
      { text: 'bit', hit: true }
    ])
  })

  it('treats regex characters in the query as text', () => {
    expect(highlightSegments('a (b) c', '(b)')).toEqual([
      { text: 'a ', hit: false },
      { text: '(b)', hit: true },
      { text: ' c', hit: false }
    ])
  })

  it('returns the text unmarked when the query has nothing to mark', () => {
    expect(highlightSegments('hello', 'x')).toEqual([{ text: 'hello', hit: false }])
  })
})

describe('excerptAround', () => {
  it('shows the part of a long post where the match is', () => {
    const text = `${'intro '.repeat(40)}the needle is here ${'outro '.repeat(40)}`
    const out = excerptAround(text, 'needle', 60)
    expect(out).toContain('needle')
    expect(out.startsWith('…')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(62)
  })

  it('leaves short text alone', () => {
    expect(excerptAround('short  post', 'post')).toBe('short post')
  })
})

describe('pushRecentSearch', () => {
  it('puts the newest first, de-duplicates case-insensitively and caps the list', () => {
    expect(pushRecentSearch(['btc', 'eth'], 'BTC')).toEqual(['BTC', 'eth'])
    expect(pushRecentSearch(Array.from({ length: 8 }, (_, i) => `q${i}`), 'new')).toHaveLength(8)
    expect(pushRecentSearch(['btc'], ' x ')).toEqual(['btc'])
  })
})
