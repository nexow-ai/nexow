// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { isCommentGifUrl, splitCommentGifs } from '~/utils/community/commentGifs'

describe('splitCommentGifs', () => {
  it('lifts a picked GIF out of the words around it', () => {
    expect(splitCommentGifs('so true https://static.klipy.com/ii/abc/clip.gif')).toEqual({
      text: 'so true',
      gifs: ['https://static.klipy.com/ii/abc/clip.gif']
    })
  })

  it('keeps ordinary links as text', () => {
    const body = 'read https://nexow.ai/docs first'
    expect(splitCommentGifs(body)).toEqual({ text: body, gifs: [] })
  })

  it('takes a sticker mark off and caps how many pictures one comment draws', () => {
    const urls = Array.from({ length: 6 }, (_, i) => `https://media.tenor.com/x${i}.gif`)
    const out = splitCommentGifs(`${urls.join(' ')} https://static.klipy.com/s.webp#sticker`)
    expect(out.gifs).toHaveLength(4)
    expect(out.text).toContain('x4.gif')
  })

  it('knows the GIF hosts and picture extensions', () => {
    expect(isCommentGifUrl('https://media.giphy.com/media/a/giphy.mp4')).toBe(true)
    expect(isCommentGifUrl('https://example.com/cat.webp?w=200')).toBe(true)
    expect(isCommentGifUrl('https://example.com/page')).toBe(false)
  })
})
