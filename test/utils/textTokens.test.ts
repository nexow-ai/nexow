// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { extractFirstLink, extractMentionQuery, tokenizeSocialText } from '../../app/utils/community/textTokens'

describe('extractMentionQuery', () => {
  it('returns the trailing @token being typed', () => {
    expect(extractMentionQuery('hello @vin')).toBe('vin')
    expect(extractMentionQuery('@vin')).toBe('vin')
    expect(extractMentionQuery('reply to @a_b.c')).toBe('a_b.c')
  })

  it('ignores mentions that are not at the end of the draft', () => {
    expect(extractMentionQuery('@vin hello')).toBeNull()
    expect(extractMentionQuery('hello @vin ')).toBeNull()
    expect(extractMentionQuery('plain text')).toBeNull()
  })

  it('requires whitespace or start before the sigil', () => {
    expect(extractMentionQuery('email@example')).toBeNull()
    expect(extractMentionQuery('a @x')).toBe('x')
  })
})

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

  it('tokenizes http(s) URLs as links', () => {
    const tokens = tokenizeSocialText('lis https://www.investir.ch/2026/07/warsh-a-parle/ stp')
    expect(tokens.map((t) => [t.type, t.text])).toEqual([
      ['text', 'lis '],
      ['link', 'https://www.investir.ch/2026/07/warsh-a-parle/'],
      ['text', ' stp']
    ])
  })

  it('keeps a URL whole — its # fragment and @ path never become tags', () => {
    const tokens = tokenizeSocialText('https://ex.ch/a@b/page#section')
    expect(tokens).toHaveLength(1)
    expect(tokens[0]).toMatchObject({ type: 'link', text: 'https://ex.ch/a@b/page#section' })
  })

  it('sheds trailing punctuation but keeps paired parens', () => {
    const [link, dot] = tokenizeSocialText('https://a.ch/x.')
    expect(link).toMatchObject({ type: 'link', text: 'https://a.ch/x' })
    expect(dot).toMatchObject({ type: 'text', text: '.' })
    expect(tokenizeSocialText('(https://a.ch/x)')[1]).toMatchObject({ type: 'link', text: 'https://a.ch/x' })
    expect(tokenizeSocialText('https://en.wikipedia.org/wiki/Widget_(economics)')[0])
      .toMatchObject({ type: 'link', text: 'https://en.wikipedia.org/wiki/Widget_(economics)' })
  })

  it('leaves non-addresses as text', () => {
    expect(tokenizeSocialText('https:// rien').every((t) => t.type === 'text')).toBe(true)
  })
})

describe('extractFirstLink', () => {
  it('returns the first URL, trimmed', () => {
    expect(extractFirstLink('vois https://a.ch/x, et https://b.ch')).toBe('https://a.ch/x')
  })

  it('returns null when there is no URL', () => {
    expect(extractFirstLink('rien à voir @vincent #tag')).toBeNull()
  })
})
