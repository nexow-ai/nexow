// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { guessCodeLanguage, isLikelyCode, languageForPath } from '~/components/code/codeLang'

describe('codeLang', () => {
  it('detects JSON blobs', () => {
    expect(isLikelyCode('{"a":1}')).toBe(true)
    expect(guessCodeLanguage('{"a":1}')).toBe('json')
  })

  it('detects JS modules', () => {
    const code = 'export async function render(ctx) {}'
    expect(isLikelyCode(code)).toBe(true)
    expect(guessCodeLanguage(code)).toBe('javascript')
  })

  it('treats markdown prose as not raw code', () => {
    expect(isLikelyCode('Here is how it works:\n\n```js\nconst a = 1\n```')).toBe(false)
  })

  describe('languageForPath', () => {
    it('reads the extension — a README used to render as JavaScript', () => {
      expect(languageForPath('README.md')).toBe('markdown')
      expect(languageForPath('docs/api.md')).toBe('markdown')
      expect(languageForPath('data.json')).toBe('json')
      expect(languageForPath('theme.css')).toBe('css')
      expect(languageForPath('index.js')).toBe('javascript')
    })

    it('falls back to javascript for anything unrecognised', () => {
      expect(languageForPath('weird')).toBe('javascript')
    })
  })
})
