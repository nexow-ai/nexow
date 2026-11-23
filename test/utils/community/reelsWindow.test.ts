import { describe, expect, it } from 'vitest'
import { reelStage, reelStill, reelsToWarm, reelVideoPreload } from '~/utils/community/reelsWindow'
import type { CommunityFeedItem, ProfileFeedMedia } from '~/types/profileFeed'

function media(id: string, type: 'image' | 'video', poster: string | null = null): ProfileFeedMedia {
  return {
    id,
    post_id: 'p',
    profile_id: 'a',
    url: `https://cdn.test/${id}.${type === 'image' ? 'jpg' : 'mp4'}`,
    storage_path: `a/p/${id}`,
    media_type: type,
    poster_url: poster,
    position: 0,
    created_at: '2026-11-01T00:00:00Z'
  }
}
type Item = Pick<CommunityFeedItem, 'kind' | 'artifact' | 'media'>
const photo = (id: string): Item => ({ kind: 'text', artifact: null, media: [media(id, 'image')] })
const video = (id: string, poster: string | null): Item => ({ kind: 'text', artifact: null, media: [media(id, 'video', poster)] })
const widget = (thumb: string | null): Item => ({
  kind: 'widget',
  artifact: { kind: 'widget', title: 'W', versions: [{ id: 'v', code: 'x', prompt: '', createdAt: 0 }], activeVersionId: 'v', ...(thumb ? { thumbnail: thumb } : {}) },
  media: []
})

describe('reels window', () => {
  it('stages slides by their distance from the one on screen', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => reelStage(i, 3))).toEqual([
      'far', 'near', 'near', 'live', 'next', 'near', 'near', 'far', 'far'
    ])
  })

  it('mounts more than one slide ahead when asked to', () => {
    expect([2, 3, 4, 5, 6, 7].map((i) => reelStage(i, 3, 2))).toEqual([
      'near', 'live', 'next', 'next', 'near', 'far'
    ])
  })

  it('picks the still a slide paints first', () => {
    expect(reelStill(photo('a'))).toBe('https://cdn.test/a.jpg')
    expect(reelStill(video('v', 'https://cdn.test/v-poster.jpg'))).toBe('https://cdn.test/v-poster.jpg')
    expect(reelStill(video('v', null))).toBeNull()
  })

  it('warms the stills of the next three slides only', () => {
    const items = [photo('0'), photo('1'), video('2', 'https://cdn.test/2-poster.jpg'), video('3', null), photo('4'), photo('5')]
    expect(reelsToWarm(items, 0)).toEqual(['https://cdn.test/1.jpg', 'https://cdn.test/2-poster.jpg'])
    expect(reelsToWarm(items, 4)).toEqual(['https://cdn.test/5.jpg'])
    expect(reelsToWarm(items, 5)).toEqual([])
  })

  it('reads a widget slide from its captured thumbnail', () => {
    const items = [photo('0'), widget('https://cdn.test/w.png'), widget(null)]
    expect(reelsToWarm(items, 0)).toEqual(['https://cdn.test/w.png'])
  })

  it('buffers only what is about to play', () => {
    expect(reelVideoPreload('live', true)).toBe('auto')
    expect(reelVideoPreload('next', false)).toBe('auto')
    expect(reelVideoPreload('near', true)).toBe('none')
    expect(reelVideoPreload('near', false)).toBe('metadata')
  })
})
