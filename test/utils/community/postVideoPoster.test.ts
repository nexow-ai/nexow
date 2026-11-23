import { describe, expect, it } from 'vitest'
import { firstFrameSrc, mediaPosterUrl, needsPoster, posterStoragePath } from '~/utils/community/postVideoPoster'
import { withinPosterWait } from '~/composables/community/usePostVideoPosters'

describe('post video posters', () => {
  it('reads a stored poster off video rows only', () => {
    expect(mediaPosterUrl({ media_type: 'video', poster_url: 'https://cdn.test/a-poster.jpg' })).toBe('https://cdn.test/a-poster.jpg')
    expect(mediaPosterUrl({ media_type: 'image', poster_url: 'https://cdn.test/a-poster.jpg' })).toBeUndefined()
    expect(mediaPosterUrl({ media_type: 'video', poster_url: null })).toBeUndefined()
    expect(mediaPosterUrl({ media_type: 'video', poster_url: 'javascript:alert(1)' })).toBeUndefined()
    expect(mediaPosterUrl({ media_type: 'video' })).toBeUndefined()
  })

  it('only asks for a repair where the column exists and is empty', () => {
    expect(needsPoster({ media_type: 'video', poster_url: null })).toBe(true)
    // A database without the column sends no key: nowhere to write one.
    expect(needsPoster({ media_type: 'video' })).toBe(false)
    expect(needsPoster({ media_type: 'video', poster_url: 'https://cdn.test/p.jpg' })).toBe(false)
    expect(needsPoster({ media_type: 'image', poster_url: null })).toBe(false)
  })

  it('stores the still next to the video, in the owner folder', () => {
    expect(posterStoragePath('u1/p1/0-123.mp4')).toBe('u1/p1/0-123-poster.jpg')
    expect(posterStoragePath('u1/p1/clip')).toBe('u1/p1/clip-poster.jpg')
    expect(posterStoragePath('u1/p.1/clip')).toBe('u1/p.1/clip-poster.jpg')
  })

  it('falls back to the first-frame fragment without doubling it', () => {
    expect(firstFrameSrc('https://cdn.test/v.mp4')).toBe('https://cdn.test/v.mp4#t=0.1')
    expect(firstFrameSrc('https://cdn.test/v.mp4#t=2')).toBe('https://cdn.test/v.mp4#t=2')
  })

  it('bounds how long a publish waits on its posters', async () => {
    let settled = false
    const never = new Promise<void>(() => {})
    const wait = withinPosterWait(never, 20).then(() => { settled = true })
    await new Promise((r) => setTimeout(r, 40))
    await wait
    expect(settled).toBe(true)
    // A rejected attach does not reject the publish.
    await expect(withinPosterWait(Promise.reject(new Error('decode')), 1000)).resolves.toBeUndefined()
  })
})
