// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { sanitizeTitle, TITLE_MODEL, TITLE_SYSTEM_PROMPT } from '~/ai-codegen/titleContract'

describe('titleContract.sanitizeTitle', () => {
  it('keeps only the first line', () => {
    expect(sanitizeTitle('BTC Candles\nignored second line')).toBe('BTC Candles')
  })

  it('strips wrapping quotes and trailing sentence punctuation (either order)', () => {
    expect(sanitizeTitle('"BTC Price Chart."')).toBe('BTC Price Chart')
    expect(sanitizeTitle('`Volume.`')).toBe('Volume')
    expect(sanitizeTitle('Heatmap!')).toBe('Heatmap')
  })

  it('trims surrounding whitespace and hard-caps to 48 chars', () => {
    const long = 'A'.repeat(60)
    expect(sanitizeTitle(`   ${long}   `)).toHaveLength(48)
  })

  it('returns empty string for blank input', () => {
    expect(sanitizeTitle('   ')).toBe('')
  })

  it('exposes a fast title model and a non-empty system prompt', () => {
    expect(TITLE_MODEL).toContain('haiku')
    expect(TITLE_SYSTEM_PROMPT.length).toBeGreaterThan(0)
  })
})
