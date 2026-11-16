// CommunityCommentNode: one comment in the threaded tree. It owns exactly one
// piece of state — the inline edit draft — and delegates every write to the
// thread above it. So what is under test is the delegation contract: who may
// see the owner controls, which event carries which comment (a reply from a
// nested child must arrive at the ROOT listener with the child's identity), and
// the save guards that stop a no-op edit from being sent as a write.

import { describe, it, expect, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, type VueWrapper } from '@vue/test-utils'
import CommentNode from '~/components/community/CommunityCommentNode.vue'
import type { CommunityComment } from '~/types/profileFeed'
import PostMediaGrid from '~/components/community/PostMediaGrid.vue'
import MediaLightbox from '~/components/community/MediaLightbox.vue'

enableAutoUnmount(afterEach)

type Branch = CommunityComment & { children: Branch[] }

const NOW = new Date().toISOString()

function comment(over: Partial<Branch> = {}): Branch {
  return {
    id: 'c-1',
    post_id: 'p-1',
    profile_id: 'u-1',
    parent_id: null,
    body: 'nice chart',
    like_count: 0,
    liked_by_viewer: false,
    created_at: NOW,
    updated_at: NOW,
    author: { username: 'ada', display_name: 'Ada', avatar_url: null },
    children: [],
    ...over
  }
}

function mount(props: {
  comment: Branch
  viewerId: string | null
  depth?: number
}): Promise<VueWrapper> {
  return mountSuspended(CommentNode, { props }) as unknown as Promise<VueWrapper>
}

const buttonWith = (wrapper: VueWrapper, label: string) =>
  wrapper.findAll('button').find((b) => b.text().includes(label))

describe('CommunityCommentNode — the comment itself', () => {
  it('renders image and video attachments and opens the gallery with an explicit URL refresh', async () => {
    const target = comment({ body: '', media: ['image', 'video'].map((kind, position) => ({
      id: `media-${position}`, post_id: 'p-1', profile_id: 'u-1', storage_path: `private/${position}`,
      url: `https://media.example/${position}`, media_type: kind as 'image' | 'video', position, created_at: NOW
    })) })
    const wrapper = await mount({ comment: target, viewerId: null })
    expect(wrapper.findComponent(PostMediaGrid).props('media')).toHaveLength(2)
    expect(wrapper.find('video').exists()).toBe(true)
    wrapper.findComponent(PostMediaGrid).vm.$emit('open', 0)
    await nextTick()
    expect(wrapper.findComponent(MediaLightbox).exists()).toBe(true)
    expect(wrapper.emitted('refresh-media')).toEqual([[target]])
  })

  it('offers a media retry without removing the comment when signed URLs are unavailable', async () => {
    const target = comment({ mediaError: true, body: 'My caption' })
    const wrapper = await mount({ comment: target, viewerId: null })
    expect(wrapper.text()).toContain('My caption')
    await buttonWith(wrapper, 'Reload media')!.trigger('click')
    expect(wrapper.emitted('refresh-media')).toEqual([[target]])
  })

  it('shows author, relative time and body', async () => {
    const wrapper = await mount({ comment: comment(), viewerId: null })
    const text = wrapper.text()
    expect(text).toContain('Ada')
    expect(text).toContain('nice chart')
    expect(text).toContain('now')
    expect(wrapper.find('a[href="/ada"]').exists()).toBe(true)
  })

  it('falls back to the handle, then to the anonymous name', async () => {
    const handleOnly = await mount({
      comment: comment({ author: { username: 'bob', display_name: null, avatar_url: null } }),
      viewerId: null
    })
    expect(handleOnly.text()).toContain('bob')

    const nameless = await mount({ comment: comment({ author: null }), viewerId: null })
    expect(nameless.text()).toContain('Nexow user')
    // No handle, no profile link — and no empty href left behind.
    expect(nameless.find('a').exists()).toBe(false)
  })

  it('marks a comment that was edited after posting', async () => {
    const untouched = await mount({ comment: comment(), viewerId: null })
    expect(untouched.text()).not.toContain('edited')

    const edited = await mount({
      comment: comment({ updated_at: new Date(Date.parse(NOW) + 1000).toISOString() }),
      viewerId: null
    })
    expect(edited.text()).toContain('edited')
  })

  it('peeks the author in-app on a plain click', async () => {
    const wrapper = await mount({
      comment: comment({ author: { username: 'zeno', display_name: 'Zeno', avatar_url: null } }),
      viewerId: null
    })
    const link = wrapper.find('a[href="/zeno"]')
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    link.element.dispatchEvent(event)
    await nextTick()
    expect(event.defaultPrevented).toBe(true)
    expect(useCommunity().profilePeekHandle.value).toBe('zeno')
  })
})

describe('CommunityCommentNode — who gets which controls', () => {
  it('offers Reply to everyone and nothing else to a stranger', async () => {
    const wrapper = await mount({ comment: comment(), viewerId: 'someone-else' })
    expect(buttonWith(wrapper, 'Reply')).toBeTruthy()
    expect(wrapper.find('button[aria-label="Edit comment"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Delete comment"]').exists()).toBe(false)
  })

  it('gives the author edit and delete', async () => {
    const target = comment()
    const wrapper = await mount({ comment: target, viewerId: 'u-1' })
    expect(wrapper.find('button[aria-label="Edit comment"]').exists()).toBe(true)

    await wrapper.find('button[aria-label="Delete comment"]').trigger('click')
    expect(wrapper.emitted('delete')).toEqual([[target]])
  })

  it('withdraws the edit button once the 1-hour window has passed', async () => {
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    const wrapper = await mount({
      comment: comment({ created_at: old, updated_at: old }),
      viewerId: 'u-1'
    })
    expect(wrapper.find('button[aria-label="Edit comment"]').exists()).toBe(false)
    // Deleting your own comment has no such deadline.
    expect(wrapper.find('button[aria-label="Delete comment"]').exists()).toBe(true)
  })

  it('emits the reply intent with the comment being answered', async () => {
    const target = comment()
    const wrapper = await mount({ comment: target, viewerId: null })
    await buttonWith(wrapper, 'Reply')!.trigger('click')
    expect(wrapper.emitted('reply')).toEqual([[target]])
  })
})

describe('CommunityCommentNode — liking', () => {
  it('offers the heart to everyone and asks the thread to toggle it', async () => {
    const target = comment()
    const wrapper = await mount({ comment: target, viewerId: null })
    const heart = wrapper.find('button[aria-label="Like"]')
    expect(heart.exists()).toBe(true)

    await heart.trigger('click')
    // The node never writes: the thread owns the optimistic flip and the write.
    expect(wrapper.emitted('like')).toEqual([[target]])
  })

  it('reads as liked, and offers to undo it, once the viewer has', async () => {
    const wrapper = await mount({
      comment: comment({ liked_by_viewer: true, like_count: 3 }),
      viewerId: 'someone-else'
    })
    expect(wrapper.find('button[aria-label="Unlike"]').exists()).toBe(true)
    expect(wrapper.find('.comment-like').classes()).toContain('is-liked')
  })

  it('keeps the count out of the row until somebody likes it', async () => {
    const quiet = await mount({ comment: comment(), viewerId: null })
    expect(quiet.find('button[aria-label="Liked by"]').exists()).toBe(false)

    const liked = await mount({ comment: comment({ like_count: 3 }), viewerId: null })
    expect(liked.find('button[aria-label="Liked by"]').text()).toBe('3')
  })
})

describe('CommunityCommentNode — inline editing', () => {
  it('opens the editor seeded with the current body and hides the action row', async () => {
    const wrapper = await mount({ comment: comment(), viewerId: 'u-1' })
    await wrapper.find('button[aria-label="Edit comment"]').trigger('click')
    await nextTick()

    const textarea = wrapper.find('textarea')
    expect(textarea.exists()).toBe(true)
    expect((textarea.element as HTMLTextAreaElement).value).toBe('nice chart')
    expect(buttonWith(wrapper, 'Reply')).toBeUndefined()
  })

  it('sends the trimmed new body up to the thread', async () => {
    const target = comment()
    const wrapper = await mount({ comment: target, viewerId: 'u-1' })
    await wrapper.find('button[aria-label="Edit comment"]').trigger('click')
    await nextTick()
    await wrapper.find('textarea').setValue('  a better chart  ')
    await buttonWith(wrapper, 'Save')!.trigger('click')
    await nextTick()

    expect(wrapper.emitted('edit')).toEqual([[target, 'a better chart']])
    // Editor closes and the comment goes back to read mode.
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('does not send a write when nothing changed, or when the body was emptied', async () => {
    const wrapper = await mount({ comment: comment(), viewerId: 'u-1' })
    await wrapper.find('button[aria-label="Edit comment"]').trigger('click')
    await nextTick()
    await buttonWith(wrapper, 'Save')!.trigger('click')
    await nextTick()
    expect(wrapper.emitted('edit')).toBeUndefined()
    expect(wrapper.find('textarea').exists()).toBe(false)

    await wrapper.find('button[aria-label="Edit comment"]').trigger('click')
    await nextTick()
    await wrapper.find('textarea').setValue('    ')
    await buttonWith(wrapper, 'Save')!.trigger('click')
    await nextTick()
    expect(wrapper.emitted('edit')).toBeUndefined()
  })

  it('drops the draft on cancel', async () => {
    const wrapper = await mount({ comment: comment(), viewerId: 'u-1' })
    await wrapper.find('button[aria-label="Edit comment"]').trigger('click')
    await nextTick()
    await wrapper.find('textarea').setValue('never mind')
    await buttonWith(wrapper, 'Cancel')!.trigger('click')
    await nextTick()

    expect(wrapper.emitted('edit')).toBeUndefined()
    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(wrapper.text()).toContain('nice chart')

    // Reopening starts from the stored body again, not the abandoned draft.
    await wrapper.find('button[aria-label="Edit comment"]').trigger('click')
    await nextTick()
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('nice chart')
  })
})

describe('CommunityCommentNode — the thread below it', () => {
  it('renders replies recursively, one level deeper', async () => {
    const reply = comment({ id: 'c-2', body: 'agreed', parent_id: 'c-1', profile_id: 'u-2' })
    const wrapper = await mount({ comment: comment({ children: [reply] }), viewerId: null })

    expect(wrapper.findAll('li')).toHaveLength(2)
    expect(wrapper.text()).toContain('agreed')
    const cards = wrapper.findAll('.comment-card')
    expect(cards[0]!.classes()).toContain('bg-elevated/35')
    expect(cards[1]!.classes()).toContain('bg-default/70')
  })

  it('forwards a nested reply/delete/edit to the root listener with the CHILD comment', async () => {
    const reply = comment({ id: 'c-2', body: 'agreed', parent_id: 'c-1', profile_id: 'u-2' })
    const wrapper = await mount({ comment: comment({ children: [reply] }), viewerId: 'u-2' })

    const child = wrapper.findAll('li')[1]!
    await child.findAll('button').find((b) => b.text().includes('Reply'))!.trigger('click')
    expect(wrapper.emitted('reply')).toEqual([[reply]])

    await child.find('button[aria-label="Delete comment"]').trigger('click')
    expect(wrapper.emitted('delete')).toEqual([[reply]])

    await child.find('button[aria-label="Edit comment"]').trigger('click')
    await nextTick()
    await child.find('textarea').setValue('strongly agreed')
    await child.findAll('button').find((b) => b.text().includes('Save'))!.trigger('click')
    await nextTick()
    expect(wrapper.emitted('edit')).toEqual([[reply, 'strongly agreed']])
  })
})

describe('CommunityCommentNode — @nexow', () => {
  it('badges the official account', async () => {
    const official = await mount({
      comment: comment({ author: { username: 'nexow', display_name: 'Nexow', avatar_url: null, is_official: true } }),
      viewerId: null
    })
    expect(official.text()).toContain('Official')

    const plain = await mount({ comment: comment(), viewerId: null })
    expect(plain.text()).not.toContain('Official')
  })

  it('shows the state its thread provides under the asking comment, and asks the thread to retry', async () => {
    const { NEXOW_REPLIES_KEY } = await import('~/composables/community/useNexowReplies')
    const retried: (string | null)[] = []
    const writing = await mountSuspended(CommentNode, {
      props: { comment: comment(), viewerId: null },
      global: { provide: { [NEXOW_REPLIES_KEY as symbol]: { view: () => ({ kind: 'writing' }), retry: async () => {} } } }
    }) as unknown as VueWrapper
    expect(writing.text()).toContain('Nexow is writing…')

    const failed = await mountSuspended(CommentNode, {
      props: { comment: comment(), viewerId: 'u-1' },
      global: {
        provide: {
          [NEXOW_REPLIES_KEY as symbol]: {
            view: () => ({ kind: 'failed', code: 'insufficient_credits', canRetry: true }),
            retry: async (id: string | null) => { retried.push(id) }
          }
        }
      }
    }) as unknown as VueWrapper
    expect(failed.text()).toContain("you're out of credits")
    expect(failed.text()).toContain('Get credits')
    await buttonWith(failed, 'Retry')!.trigger('click')
    expect(retried).toEqual(['c-1'])
  })
})

describe('CommunityCommentNode — a widget answer (0174)', () => {
  const artifact = {
    kind: 'widget',
    title: 'BTC heatmap',
    activeVersionId: 'v1',
    versions: [{ id: 'v1', code: '<div>hi</div>', prompt: '', createdAt: 1 }]
  }

  it('draws the attached widget with its run and import actions', async () => {
    const wrapper = await mount({ comment: comment({ artifact }), viewerId: null })
    const card = wrapper.find('[data-testid="comment-widget"]')
    expect(card.exists()).toBe(true)
    expect(card.text()).toContain('BTC heatmap')
    expect(card.text()).toContain('Run')
    expect(card.text()).toContain('Save')
    expect(card.text()).toContain('Fork')
    expect(wrapper.text()).toContain('nice chart')
  })

  it('shows a widget alone, without an empty paragraph for the words', async () => {
    const wrapper = await mount({ comment: comment({ body: '', artifact }), viewerId: null })
    expect(wrapper.find('[data-testid="comment-widget"]').exists()).toBe(true)
    expect(wrapper.find('p.whitespace-pre-wrap').exists()).toBe(false)
  })

  it('draws nothing extra for a plain comment or an artifact it cannot read', async () => {
    const plain = await mount({ comment: comment(), viewerId: null })
    expect(plain.find('[data-testid="comment-widget"]').exists()).toBe(false)
    const odd = await mount({ comment: comment({ artifact: { kind: 'link' } }), viewerId: null })
    expect(odd.find('[data-testid="comment-widget"]').exists()).toBe(false)
  })
})
