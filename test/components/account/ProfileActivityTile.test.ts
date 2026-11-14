// One activity in a profile's Activity tab. A widget post's media is the phone
// stage every widget card wears: 9:16, filled edge to edge by the widget's
// picture (fitted over a blur of itself), else the widget running, else
// generated art — its name on the frosted glass. The tile around it stays a row,
// so a comment or a like reads beside the (smaller) stage of the post it quotes.
// The popup runs the widget on a full-size phone stage.
//
// UiModal teleports its body to document.body.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ProfileActivityTile from '~/components/account/ProfileActivityTile.vue'
import type { ProfileActivityItem } from '~/types/profileFeed'

enableAutoUnmount(afterEach)

const client = {
  from: vi.fn(() => ({ update: () => ({ eq: async () => ({ error: null }) }) }))
}
mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAppearance', () => () => ({ activeKey: ref('dark') }))

const stubs = {
  CommunityWidgetPreview: true,
  CommunityPostModal: true,
  CommunityComments: true,
  CommunityReactionBar: true,
  CommunityMediaLightbox: true,
  CommunityPostLinkCard: true
}

const runnable = {
  kind: 'widget',
  title: 'BTC desk',
  versions: [{ id: 'v1', prompt: '', code: 'export function render(){}', createdAt: 1 }],
  activeVersionId: 'v1'
}

function activity(over: Partial<ProfileActivityItem> = {}): ProfileActivityItem {
  return {
    activity_type: 'post',
    activity_at: '2026-11-01T00:00:00Z',
    activity_id: 'act-1',
    comment_body: null,
    post_id: 'post-1',
    post_body: 'shipped my order-flow desk',
    post_kind: 'widget',
    post_artifact: runnable,
    post_visibility: 'public',
    post_created_at: '2026-11-01T00:00:00Z',
    like_count: 2,
    comment_count: 1,
    view_count: 9,
    is_own_post: true,
    author_id: 'u-1',
    author_username: 'ada',
    author_display_name: 'Ada',
    author_avatar_url: null,
    author_country_code: null,
    author_accent_color: null,
    author_profile_theme: null,
    media: [],
    ...over
  }
}

const mount = (item: ProfileActivityItem) =>
  mountSuspended(ProfileActivityTile, {
    props: { item, ownerName: 'Ada', ownerUsername: 'ada' },
    global: { stubs }
  })

describe('AccountProfileActivityTile — a widget on its phone stage', () => {
  it('fits a widget\'s picture over a blur of itself on a 9:16 stage, its name on the glass', async () => {
    const wrapper = await mount(activity({ post_artifact: { ...runnable, thumbnail: 'data:image/png;base64,AAAA' } }))
    const stage = wrapper.find('[data-testid="activity-widget-stage"]')
    expect(stage.exists()).toBe(true)
    expect(stage.classes()).toContain('aspect-[9/16]')
    expect(stage.classes()).toContain('phone-card')

    const pictures = stage.findAll('img[src="data:image/png;base64,AAAA"]')
    expect(pictures).toHaveLength(2)
    expect(pictures[0]!.classes()).toContain('phone-backdrop')
    expect(pictures[1]!.classes()).toContain('object-contain')
    // A picture costs nothing: no sandbox on the tile.
    expect(stage.find('community-widget-preview-stub').exists()).toBe(false)

    expect(stage.find('.phone-glass').text()).toContain('BTC desk')
    // The activity itself still reads above the stage.
    expect(wrapper.text()).toContain('shipped my order-flow desk')
  })

  it('runs the widget on the stage when it has no picture yet', async () => {
    const wrapper = await mount(activity())
    const preview = wrapper.find('[data-testid="activity-widget-stage"] community-widget-preview-stub')
    expect(preview.exists()).toBe(true)
    // Stub attrs land flattened (postId → postid); true booleans as ''.
    expect(preview.attributes('postid')).toBe('post-1')
    expect(preview.attributes('docstoggle')).not.toBe('')
  })

  it('gives a widget with nothing to show generated art', async () => {
    const wrapper = await mount(activity({ post_artifact: null }))
    const stage = wrapper.find('[data-testid="activity-widget-stage"]')
    expect(stage.find('[data-testid="activity-widget-art"]').exists()).toBe(true)
    expect(stage.find('[data-testid="activity-widget-art"]').attributes('style')).toContain('linear-gradient')
    // Nothing to run, so nothing to open.
    expect(stage.find('button[aria-label="View widget"]').exists()).toBe(false)
    expect(stage.find('.phone-glass').text()).toContain('Widget')
  })

  it('quotes a commented widget on a smaller stage, the comment readable above it', async () => {
    const wrapper = await mount(activity({
      activity_type: 'comment',
      comment_body: 'love the depth chart',
      is_own_post: false,
      author_username: 'grace',
      author_display_name: 'Grace',
      post_artifact: { ...runnable, thumbnail: 'https://x.io/desk.jpg' }
    }))
    expect(wrapper.text()).toContain('love the depth chart')
    const stages = wrapper.findAll('[data-testid="activity-widget-stage"]')
    expect(stages).toHaveLength(1)
    expect(stages[0]!.classes()).toContain('w-[min(100%,8.5rem)]')
    expect(stages[0]!.find('img.object-contain').attributes('src')).toBe('https://x.io/desk.jpg')
  })

  it('opens the widget running on a full-size phone stage', async () => {
    const wrapper = await mount(activity({ post_artifact: { ...runnable, thumbnail: 'https://x.io/desk.jpg' } }))
    const badge = wrapper.find('[data-testid="activity-widget-stage"] button.phone-badge')
    expect(badge.attributes('aria-label')).toBe('View widget')
    await badge.trigger('click')
    await flushPromises()

    const popup = document.body.querySelector('[data-testid="activity-widget-popup"]')
    expect(popup).not.toBeNull()
    expect(popup!.className).toContain('aspect-[9/16]')
    const preview = popup!.querySelector('community-widget-preview-stub')
    expect(preview?.getAttribute('eager')).toBe('true')
  })
})
