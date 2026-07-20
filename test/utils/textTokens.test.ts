// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { tokenizeSocialText } from '../../app/utils/community/textTokens'

describe('tokenizeSocialText', () => {
  it('splits text, mentions, and hashtags in order', () => {
    const tokens = tokenizeSocialText('hey @vincent check #trading now')
    expect(tokens.map((t) => [t.type, t.text])).toEqual([
      ['text', 'hey '],
      ['mention', '@vincent'],
      ['text', ' check '],
      ['hashtag', '#trading'],
      ['text', ' now']
    ])
  })

  it('handles adjacent tokens and punctuation boundaries', () => {
    const tokens = tokenizeSocialText('@a_b.c: #x-y!')
    expect(tokens.map((t) => [t.type, t.text])).toEqual([
      ['mention', '@a_b.c'],
      ['text', ': '],
      ['hashtag', '#x-y'],
      ['text', '!']
    ])
  })

  it('supports unicode letters in tags', () => {
    const tokens = tokenizeSocialText('#économie et @rené')
    expect(tokens[0]).toMatchObject({ type: 'hashtag', text: '#économie' })
    expect(tokens[2]).toMatchObject({ type: 'mention', text: '@rené' })
  })

  it('returns the whole body as one text token when nothing matches', () => {
    expect(tokenizeSocialText('plain body')).toEqual([
      { key: 'text-0', text: 'plain body', type: 'text' }
    ])
    // Bare sigils with no word character after them are not tokens.
    expect(tokenizeSocialText('# @ #!').every((t) => t.type === 'text')).toBe(true)
  })
})
