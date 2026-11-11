// @vitest-environment node
//
// What Kwami says out of what the Copilot writes. The chunker sees markdown a few
// characters at a time, so every case is also fed character by character: streaming
// must never read a half-received fence, table or emphasis marker.
import { describe, expect, it } from 'vitest'
import { cleanInline, createSpeechChunker, lastSentenceBoundary, speakableChunks, textDelta } from '~/kwami/voice/speech'

function streamed(md: string, opts?: Parameters<typeof createSpeechChunker>[0]): string[] {
  const c = createSpeechChunker(opts)
  const out: string[] = []
  for (const ch of md) out.push(...c.push(ch))
  out.push(...c.flush())
  return out
}

describe('cleanInline', () => {
  it('reads links by label and drops urls, images and markers', () => {
    expect(cleanInline('See [the docs](https://x.io/a) and https://y.io now')).toBe('See the docs and now')
    expect(cleanInline('![chart](a.png)**Bold** _it_ `code` ~~gone~~')).toBe('Bold it code gone')
  })

  it('keeps snake_case words intact', () => {
    expect(cleanInline('the open_interest field')).toBe('the open_interest field')
  })
})

describe('lastSentenceBoundary', () => {
  it('finds the end of the last complete sentence', () => {
    expect(lastSentenceBoundary('One. Two! Thr')).toBe('One. Two!'.length)
    expect(lastSentenceBoundary('No end yet')).toBe(0)
  })

  it('does not split on abbreviations or decimals', () => {
    expect(lastSentenceBoundary('Use e.g. this')).toBe(0)
    expect(lastSentenceBoundary('Price is 3.5 now')).toBe(0)
  })
})

describe('createSpeechChunker', () => {
  it('speaks the first sentence alone, then merges up to minChars', () => {
    const md = 'Sure. BTC is at 64k, up 2% today. ETH is flat. SOL fell 3% after the unlock news this morning.'
    const out = speakableChunks(md, { minChars: 40 })
    expect(out[0]).toBe('Sure.')
    expect(out.slice(1).join(' ')).toBe('BTC is at 64k, up 2% today. ETH is flat. SOL fell 3% after the unlock news this morning.')
    expect(out.every((c, i) => i === 0 || i === out.length - 1 || c.length >= 40)).toBe(true)
  })

  it('emits the first sentence before the rest has arrived', () => {
    const c = createSpeechChunker()
    expect(c.push('Done. I built the')).toEqual(['Done.'])
    expect(c.push(' widget')).toEqual([])
    expect(c.flush()).toEqual(['I built the widget'])
  })

  it('never reads code fences or tables, streamed or not', () => {
    const md = 'Here it is.\n\n```ts\nconst a = 1. // not read.\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nThat is all.'
    for (const out of [speakableChunks(md), streamed(md)]) {
      const said = out.join(' ')
      expect(said).not.toMatch(/const|not read|\|/)
      expect(said).toContain('Here it is.')
      expect(said).toContain('That is all.')
    }
  })

  it('turns headings and list items into sentences', () => {
    const md = '## Summary\n- first point\n- second point\n1. third'
    expect(speakableChunks(md, { minChars: 1 })).toEqual(['Summary.', 'first point.', 'second point.', 'third.'])
  })

  it('gives the same words streamed as in one piece', () => {
    const md = 'Your **portfolio** is up [1.2%](https://x.io). The biggest mover is NVDA.\n\n- AAPL flat\n- MSFT up'
    expect(streamed(md).join(' ')).toBe(speakableChunks(md).join(' '))
  })

  it('stops at the cap and says the tail once', () => {
    const md = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} is here.`).join(' ')
    const out = speakableChunks(md, { capChars: 120, tail: 'The rest is in the chat.' })
    expect(out.at(-1)).toBe('The rest is in the chat.')
    expect(out.slice(0, -1).join(' ').length).toBeLessThanOrEqual(120)
  })

  it('splits a run-on sentence at a comma', () => {
    const long = `${'word '.repeat(40)}, ${'more '.repeat(40)}end.`
    const out = speakableChunks(long, { maxChunkChars: 220, minChars: 1 })
    expect(out.length).toBeGreaterThan(1)
    expect(out.every((c) => c.length <= 220)).toBe(true)
  })
})

describe('textDelta', () => {
  it('returns the extension, or a reset when the text was replaced', () => {
    expect(textDelta('Hello', 'Hello world')).toEqual({ delta: ' world', reset: false })
    expect(textDelta('Hello', 'Bye')).toEqual({ delta: 'Bye', reset: true })
  })
})
