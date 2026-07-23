// Smoke tests for the shared post card — the one component every surface
// (community feed, profile pages, permalink) renders posts through.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PostCard from '~/components/community/PostCard.vue'
import type { PostCardPost } from '~/types/profileFeed'

function post(over: Partial<PostCardPost> = {}): PostCardPost {
  return {
    id: 'post-1',
    profile_id: 'author-1',
    body: 'hello community',
    kind: 'text',
    artifact: null,
    like_count: 3,
    comment_count: 1,
    install_count: 0,
    pinned_at: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    media: [],
    ...over
  }
}

describe('CommunityPostCard', () => {
  it('renders body, author and timestamp link to the permalink', async () => {
    const wrapper = await mountSuspended(PostCard, {
      props: { post: post(), authorName: 'Ada', authorUsername: 'ada' }
    })
    expect(wrapper.text()).toContain('hello community')
    expect(wrapper.text()).toContain('Ada')
    expect(wrapper.find('a[href="/p/post-1"]').exists()).toBe(true)
  })

  it('shows the follow button in community context and emits follow', async () => {
    const wrapper = await mountSuspended(PostCard, {
      props: { post: post(), authorName: 'Ada', showFollow: true, following: false }
    })
    const follow = wrapper.findAll('button').find((b) => b.text().includes('Follow'))
    expect(follow).toBeTruthy()
    await follow!.trigger('click')
    expect(wrapper.emitted('follow')).toHaveLength(1)
  })

  it('shows owner pin/delete controls only when editable, and the pinned badge', async () => {
    const readOnly = await mountSuspended(PostCard, {
      props: { post: post(), authorName: 'Ada' }
    })
    expect(readOnly.find('button[aria-label="Pin post"]').exists()).toBe(false)
    expect(readOnly.find('button[aria-label="Delete post"]').exists()).toBe(false)

    const editable = await mountSuspended(PostCard, {
      props: { post: post({ pinned_at: '2026-07-02T00:00:00Z' }), authorName: 'Ada', editable: true }
    })
    expect(editable.find('button[aria-label="Unpin post"]').exists()).toBe(true)
    expect(editable.find('button[aria-label="Delete post"]').exists()).toBe(true)
    expect(editable.text()).toContain('Pinned')

    await editable.find('button[aria-label="Unpin post"]').trigger('click')
    expect(editable.emitted('pin')).toEqual([[false]])
    await editable.find('button[aria-label="Delete post"]').trigger('click')
    expect(editable.emitted('delete')).toHaveLength(1)
  })

  it('marks edited posts and hides interactions without the injected store', async () => {
    const wrapper = await mountSuspended(PostCard, {
      props: {
        post: post({ updated_at: '2026-07-01T01:00:00Z' }),
        authorName: 'Ada',
        interactive: true
      }
    })
    expect(wrapper.text()).toContain('edited')
    // interactive without a provided interactions store renders no like row
    expect(wrapper.find('button[aria-label="Like"]').exists()).toBe(false)
  })
})
