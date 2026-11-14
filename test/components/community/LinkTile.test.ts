// CommunityLinkTile — one saved link as a board tile. Two things it promises:
//
//   a playable link becomes a player IN PLACE, but only once you ask (twenty
//   saved reels must not spin up twenty third-party iframes on first paint), and
//
//   a link with no embed stays a card that opens the original — never a broken
//   frame, never a dead tile.
//
// The player itself is WidgetsMediaEmbed's job and is stubbed here; what matters
// is which branch the tile chooses, and that it can always be got out of.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinkTile from '~/components/community/LinkTile.vue'
import type { BoardLinkMeta, ProfileBoardItem } from '~/types/boards'

function item(over: Partial<ProfileBoardItem> = {}): ProfileBoardItem {
  return {
    id: 'i1',
    board_id: 'b1',
    profile_id: 'uid-1',
    kind: 'link',
    url: 'https://example.com/blog/a-post',
    storage_path: null,
    artifact: null,
    meta: null,
    post_id: null,
    position: 0,
    span_x: 1,
    span_y: 1,
    created_at: '2026-07-01T00:00:00Z',
    ...over
  }
}

function meta(over: Partial<BoardLinkMeta> = {}): BoardLinkMeta {
  return { provider: 'web', ...over }
}

const stubs = { WidgetsMediaEmbed: { template: '<div class="media-embed" />' } }
const mount = (props: { item: ProfileBoardItem, phone?: boolean }) =>
  mountSuspended(LinkTile, { props, global: { stubs } })

// While playing, the "Open original" control is ALSO an <a>; the card link is
// the one carrying the nofollow rel, so match that rather than any anchor.
const CARD = 'a[rel*="nofollow"]'
const YOUTUBE = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'

describe('CommunityLinkTile — a link with no embed', () => {
  it('stays a card that opens the original in a new tab, safely', async () => {
    const wrapper = await mount({ item: item() })
    const link = wrapper.find(CARD)
    expect(link.attributes('href')).toBe('https://example.com/blog/a-post')
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toContain('noopener')
    // The footer glyph says "this leaves Nexow", not "this plays".
    expect(wrapper.find('span[name="i-lucide-external-link"]').exists()).toBe(true)
    expect(wrapper.find('span[name="i-lucide-play"]').exists()).toBe(false)
  })

  it('lets a plain click navigate instead of hijacking it', async () => {
    const wrapper = await mount({ item: item() })
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    wrapper.find(CARD).element.dispatchEvent(event)
    await wrapper.vm.$nextTick()
    expect(event.defaultPrevented).toBe(false)
    expect(wrapper.find(CARD).exists()).toBe(true)
  })

  it('shows the stored thumbnail, captioned with the link title', async () => {
    const wrapper = await mount({
      item: item({ meta: meta({ title: 'A post', thumbnailUrl: 'https://cdn.test/t.jpg' }) })
    })
    const img = wrapper.find('img')
    expect(img.attributes('src')).toBe('https://cdn.test/t.jpg')
    expect(img.attributes('alt')).toBe('A post')
    expect(img.attributes('referrerpolicy')).toBe('no-referrer')
    expect(img.attributes('loading')).toBe('lazy')
  })

  it('falls back to a readable slice of the url when the source gave no title', async () => {
    // Instagram routinely refuses one; a tile reading "undefined" would be worse
    // than no tile at all.
    const wrapper = await mount({ item: item({ url: 'https://www.example.com/blog/a-post' }) })
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.text()).toContain('example.com/blog/a-post')
  })

  it('credits the author when the snapshot has one', async () => {
    const wrapper = await mount({
      item: item({ meta: meta({ provider: 'tiktok', authorName: '@dancer' }) })
    })
    expect(wrapper.text()).toContain('@dancer')
    // The source is identified by its brand mark (an inlined svg), not by the
    // generic lucide glyph the tile used before LinkProviderLogo existed.
    expect(wrapper.find('svg[viewBox="0 0 24 24"] path').exists()).toBe(true)
  })

  it('names the provider when there is no author', async () => {
    const wrapper = await mount({ item: item({ meta: meta({ provider: 'tiktok' }) }) })
    expect(wrapper.text()).toContain('TikTok')
  })

  it('falls back to the site name, then the bare host, for an unknown provider', async () => {
    const named = await mount({
      item: item({ meta: meta({ provider: 'web', siteName: 'The Verge' }) })
    })
    expect(named.text()).toContain('The Verge')

    const bare = await mount({ item: item({ meta: meta({ provider: 'web' }) }) })
    expect(bare.text()).toContain('example.com')
    expect(bare.find('span[name="i-lucide-link"]').exists()).toBe(true)
  })

  it('survives a row with no url at all', async () => {
    const wrapper = await mount({ item: item({ url: null }) })
    expect(wrapper.find(CARD).attributes('href')).toBeUndefined()
    expect(wrapper.find('span[name="i-lucide-external-link"]').exists()).toBe(true)
  })
})

describe('CommunityLinkTile — a playable link', () => {
  it('advertises playback but mounts no player before it is asked to', async () => {
    const wrapper = await mount({ item: item({ url: YOUTUBE }) })
    expect(wrapper.findAll('span[name="i-lucide-play"]').length).toBeGreaterThan(0)
    expect(wrapper.find('.media-embed').exists()).toBe(false)
    expect(wrapper.find(CARD).exists()).toBe(true)
  })

  it('swaps the card for the player on click, without following the link', async () => {
    const wrapper = await mount({ item: item({ url: YOUTUBE }) })
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    wrapper.find(CARD).element.dispatchEvent(event)
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()

    expect(event.defaultPrevented).toBe(true)
    expect(wrapper.find(CARD).exists()).toBe(false)
    expect(wrapper.find('.media-embed').exists()).toBe(true)
  })

  it('offers a way back to the card and a way out to the source while playing', async () => {
    const wrapper = await mount({ item: item({ url: YOUTUBE }) })
    await wrapper.find(CARD).trigger('click')

    expect(wrapper.find('button[aria-label="Close player"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Open original"]').exists()).toBe(true)

    await wrapper.find('button[aria-label="Close player"]').trigger('click')
    expect(wrapper.find(CARD).exists()).toBe(true)
    expect(wrapper.find('.media-embed').exists()).toBe(false)
  })

  it('resolves a short link through the stored canonical url', async () => {
    // vm.tiktok.com carries no video id — only the resolved URL does, which is
    // exactly why resolve-link stores it.
    const wrapper = await mount({
      item: item({
        url: 'https://vm.tiktok.com/ZMabcdef/',
        meta: meta({
          provider: 'tiktok',
          canonicalUrl: 'https://www.tiktok.com/@a/video/7123456789012345678'
        })
      })
    })
    expect(wrapper.findAll('span[name="i-lucide-play"]').length).toBeGreaterThan(0)
    await wrapper.find(CARD).trigger('click')
    expect(wrapper.find('.media-embed').exists()).toBe(true)
  })

  it('stays a plain card when the short link never got resolved', async () => {
    const wrapper = await mount({
      item: item({ url: 'https://vm.tiktok.com/ZMabcdef/', meta: meta({ provider: 'tiktok' }) })
    })
    expect(wrapper.find('span[name="i-lucide-external-link"]').exists()).toBe(true)
    await wrapper.find(CARD).trigger('click')
    expect(wrapper.find('.media-embed').exists()).toBe(false)
  })

  it('stops playing when the tile is recycled for another link', async () => {
    // The grid reuses tiles as it scrolls; a tile that scrolled away must not
    // keep a video running behind the next one.
    const wrapper = await mount({ item: item({ url: YOUTUBE }) })
    await wrapper.find(CARD).trigger('click')
    expect(wrapper.find('.media-embed').exists()).toBe(true)

    await wrapper.setProps({ item: item({ id: 'i2', url: YOUTUBE }) })
    expect(wrapper.find('.media-embed').exists()).toBe(false)
    expect(wrapper.find(CARD).exists()).toBe(true)
  })
})

describe('CommunityLinkTile — as a phone card (moodboard tiles)', () => {
  it('fits the preview over a blurred copy of itself and puts title + source on the glass', async () => {
    const wrapper = await mount({
      item: item({ meta: meta({ provider: 'tiktok', title: 'A reel', authorName: '@dancer', thumbnailUrl: 'https://cdn.test/t.jpg' }) }),
      phone: true
    })
    const [backdrop, fitted] = wrapper.findAll('img[src="https://cdn.test/t.jpg"]')
    expect(backdrop!.classes()).toContain('phone-backdrop')
    expect(backdrop!.attributes('aria-hidden')).toBe('true')
    expect(fitted!.classes()).toContain('object-contain')
    expect(fitted!.attributes('alt')).toBe('A reel')
    expect(fitted!.attributes('referrerpolicy')).toBe('no-referrer')

    const glass = wrapper.find('[data-testid="link-tile-glass"]')
    expect(glass.classes()).toContain('phone-glass')
    expect(glass.text()).toContain('A reel')
    expect(glass.text()).toContain('@dancer')
    expect(wrapper.find('[data-testid="link-tile-art"]').exists()).toBe(false)
  })

  it('gives a link with no picture generated art, titled once', async () => {
    const wrapper = await mount({ item: item({ meta: meta({ title: 'A post' }) }), phone: true })
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('[data-testid="link-tile-art"]').text()).toContain('A post')
    // The art already says it; the glass carries only the source.
    expect(wrapper.find('[data-testid="link-tile-glass"]').text()).not.toContain('A post')
  })

  it('still opens the original, or plays in place where it can', async () => {
    const plain = await mount({ item: item(), phone: true })
    expect(plain.find(CARD).attributes('href')).toBe('https://example.com/blog/a-post')
    expect(plain.find(CARD).attributes('target')).toBe('_blank')
    expect(plain.find('span[name="i-lucide-external-link"]').exists()).toBe(true)

    const playable = await mount({ item: item({ url: YOUTUBE }), phone: true })
    await playable.find(CARD).trigger('click')
    expect(playable.find('.media-embed').exists()).toBe(true)
    expect(playable.find('button[aria-label="Close player"]').exists()).toBe(true)
  })

  it('leaves the default tile alone', async () => {
    const wrapper = await mount({ item: item() })
    expect(wrapper.find('[data-testid="link-tile-phone"]').exists()).toBe(false)
    expect(wrapper.find('.phone-glass').exists()).toBe(false)
  })
})
