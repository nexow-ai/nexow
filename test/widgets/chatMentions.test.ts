// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { applyCompletion, extractTrigger, mentionedFilesIn, rankMentions, type MentionCandidate } from '~/widgets/chatMentions'

describe('extractTrigger', () => {
  it('a slash only at column 0, while the token has no whitespace', () => {
    expect(extractTrigger('/co', 3)).toEqual({ kind: 'slash', query: 'co', range: [0, 3] })
    expect(extractTrigger('/', 1)).toEqual({ kind: 'slash', query: '', range: [0, 1] })
    expect(extractTrigger('/connect open', 13)).toBeNull()
    expect(extractTrigger('fix /co', 7)).toBeNull()
  })
  it('an @ only at the start or after whitespace, caret-aware', () => {
    expect(extractTrigger('@li', 3)).toEqual({ kind: 'mention', query: 'li', range: [0, 3] })
    expect(extractTrigger('edit @lib/a', 11)).toEqual({ kind: 'mention', query: 'lib/a', range: [5, 11] })
    expect(extractTrigger('mail@x', 6)).toBeNull()
    expect(extractTrigger('edit @lib/a and more', 11)).toEqual({ kind: 'mention', query: 'lib/a', range: [5, 11] })
    expect(extractTrigger('edit @lib/a and more', 20)).toBeNull()
  })
})

describe('applyCompletion', () => {
  it('replaces the trigger range and places the caret after the inserted token', () => {
    expect(applyCompletion('edit @li now', [5, 8], '@lib/a.js')).toEqual({ text: 'edit @lib/a.js  now', caret: 15 })
    expect(applyCompletion('/co', [0, 3], '/compact')).toEqual({ text: '/compact ', caret: 9 })
  })
})

describe('rankMentions', () => {
  const items: MentionCandidate[] = [
    { kind: 'file', value: 'index.js', label: 'index.js' },
    { kind: 'file', value: 'lib/api.js', label: 'lib/api.js' },
    { kind: 'file', value: 'lib/format.js', label: 'lib/format.js' },
    { kind: 'venue', value: '@open_meteo', label: 'Open-Meteo' }
  ]
  it('prefix beats basename beats substring, registry order breaks ties', () => {
    expect(rankMentions('lib', items).map((c) => c.value)).toEqual(['lib/api.js', 'lib/format.js'])
    expect(rankMentions('api', items).map((c) => c.value)).toEqual(['lib/api.js'])
    expect(rankMentions('open', items).map((c) => c.value)).toEqual(['@open_meteo'])
    expect(rankMentions('', items)).toHaveLength(4)
    expect(rankMentions('zzz', items)).toEqual([])
  })
})

describe('mentionedFilesIn', () => {
  it('returns exact known paths once, ignoring trailing punctuation and unknown tokens', () => {
    const paths = ['index.js', 'lib/api.js']
    expect(mentionedFilesIn('look at @lib/api.js, then @index.js. also @lib/api.js and @nope.js', paths)).toEqual(['lib/api.js', 'index.js'])
    expect(mentionedFilesIn('mail@index.js is not a mention', paths)).toEqual([])
  })
})
