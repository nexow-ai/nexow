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

const stubs = { WidgetsMediaEmbed: true }
const mount = (props: { item: ProfileBoardItem }) =>
  mountSuspended(LinkTile, { props, global: { stubs } })

const YOUTUBE = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'

describe('CommunityLinkTile — a link with no embed', () => {
  it('stays a card that opens the original in a new tab, safely', async () => {
    const wrapper = await mount({ item: item() })
    const link = wrapper.find('a')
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
    wrapper.find('a').element.dispatchEvent(event)
    await wrapper.vm.$nextTick()
    expect(event.defaultPrevented).toBe(false)
    expect(wrapper.find('a').exists()).toBe(true)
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
    expect(wrapper.find('span[name="i-lucide-music"]').exists()).toBe(true)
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
    expect(wrapper.find('a').attributes('href')).toBeUndefined()
    expect(wrapper.find('span[name="i-lucide-external-link"]').exists()).toBe(true)
  })
})

describe('CommunityLinkTile — a playable link', () => {
  it('advertises playback but mounts no player before it is asked to', async () => {
    const wrapper = await mount({ item: item({ url: YOUTUBE }) })
    expect(wrapper.findAll('span[name="i-lucide-play"]').length).toBeGreaterThan(0)
    expect(wrapper.find('widgetsmediaembed-stub').exists()).toBe(false)
    expect(wrapper.find('a').exists()).toBe(true)
  })

  it('swaps the card for the player on click, without following the link', async () => {
    const wrapper = await mount({ item: item({ url: YOUTUBE }) })
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    wrapper.find('a').element.dispatchEvent(event)
    await wrapper.vm.$nextTick()

    expect(event.defaultPrevented).toBe(true)
    expect(wrapper.find('a').exists()).toBe(false)
    expect(wrapper.find('widgetsmediaembed-stub').exists()).toBe(true)
  })

  it('offers a way back to the card and a way out to the source while playing', async () => {
    const wrapper = await mount({ item: item({ url: YOUTUBE }) })
    await wrapper.find('a').trigger('click')

    expect(wrapper.find('button[aria-label="Close player"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Open original"]').exists()).toBe(true)

    await wrapper.find('button[aria-label="Close player"]').trigger('click')
    expect(wrapper.find('a').exists()).toBe(true)
    expect(wrapper.find('widgetsmediaembed-stub').exists()).toBe(false)
  })

  it('resolves a short link through the stored canonical url', async () => {
    // vm.tiktok.com carries no video id — only the resolved URL does, which is
    // exactly why resolve-link stores it.
    const wrapper = await mount({
      item: item({
        url: 'https://vm.tiktok.com/ZMabcdef/',
        meta: meta({ provider: 'tiktok', canonicalUrl: 'https://www.tiktok.com/@a/video/12345' })
      })
    })
    expect(wrapper.findAll('span[name="i-lucide-play"]').length).toBeGreaterThan(0)
    await wrapper.find('a').trigger('click')
    expect(wrapper.find('widgetsmediaembed-stub').exists()).toBe(true)
  })

  it('stops playing when the tile is recycled for another link', async () => {
    // The grid reuses tiles as it scrolls; a tile that scrolled away must not
    // keep a video running behind the next one.
    const wrapper = await mount({ item: item({ url: YOUTUBE }) })
    await wrapper.find('a').trigger('click')
    expect(wrapper.find('widgetsmediaembed-stub').exists()).toBe(true)

    await wrapper.setProps({ item: item({ id: 'i2', url: YOUTUBE }) })
    expect(wrapper.find('widgetsmediaembed-stub').exists()).toBe(false)
    expect(wrapper.find('a').exists()).toBe(true)
  })
})
