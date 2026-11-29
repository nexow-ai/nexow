// @vitest-environment node
// highlightSegments — what the draft highlight layer paints. The overlay sits
// glyph-for-glyph over the real field, so the one promise that matters is that
// the segments rebuild the draft EXACTLY; after that, that tags are classified
// the same way a published body links them.

import { describe, it, expect } from 'vitest'
import { hasHighlight, highlightSegments } from '~/utils/community/mentionHighlight'

const join = (draft: string) => highlightSegments(draft).map((s) => s.text).join('')

describe('highlightSegments', () => {
  it('returns nothing for an empty draft', () => {
    expect(highlightSegments('')).toEqual([])
  })

  it('splits mentions and hashtags out of the plain text', () => {
    expect(highlightSegments('hi @ada, see #nexow!')).toEqual([
      { text: 'hi ', kind: 'text' },
      { text: '@ada', kind: 'mention' },
      { text: ', see ', kind: 'text' },
      { text: '#nexow', kind: 'hashtag' },
      { text: '!', kind: 'text' }
    ])
  })

  it('keeps links plain and merges them into the surrounding text', () => {
    expect(highlightSegments('read https://a.ch/x#frag. @bo')).toEqual([
      { text: 'read https://a.ch/x#frag. ', kind: 'text' },
      { text: '@bo', kind: 'mention' }
    ])
  })

  it('highlights the mention still being typed at the end', () => {
    expect(highlightSegments('ping @gr').at(-1)).toEqual({ text: '@gr', kind: 'mention' })
  })

  it('leaves a lone @ or # as text', () => {
    expect(highlightSegments('a @ b # c')).toEqual([{ text: 'a @ b # c', kind: 'text' }])
  })

  it.each([
    'plain text only',
    '@ada',
    'line one\n@ada\n\n#tag\n',
    '  leading and trailing spaces @x.y-z_1  ',
    'tabs\t@é_ü and emoji 🎉 #café',
    'https://example.com/@user/#hash @real',
    'mail me a@b.ch'
  ])('rebuilds the draft character for character: %j', (draft) => {
    expect(join(draft)).toBe(draft)
  })

  it('reports whether there is anything to highlight', () => {
    expect(hasHighlight(highlightSegments('nothing here'))).toBe(false)
    expect(hasHighlight(highlightSegments('hey @ada'))).toBe(true)
    expect(hasHighlight(highlightSegments('#tag'))).toBe(true)
  })
})
