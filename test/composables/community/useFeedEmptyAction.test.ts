// An empty feed never just says so: it offers the ONE action that fills it. Which one
// depends on why it is empty — and guessing wrong strands the reader (telling someone
// to "find people" when a hashtag is what emptied the feed, for instance).

import { describe, it, expect } from 'vitest'
import { defineComponent, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useFeedEmptyAction } from '~/composables/community/useFeedEmptyAction'
import { NO_FEED_FILTER, type FeedFilter } from '~/utils/community/feedFilter'

async function setup(over: {
  items?: unknown[]
  tag?: string | null
  friendTag?: string | null
  mode?: string
  filter?: FeedFilter
  authed?: boolean
} = {}) {
  const feed = {
    items: ref(over.items ?? []),
    tag: ref(over.tag ?? null),
    friendTag: ref(over.friendTag ?? null),
    mode: ref(over.mode ?? 'discover')
  }
  const filter = ref<FeedFilter>(over.filter ?? { ...NO_FEED_FILTER })
  const authed = ref(over.authed ?? true)
  let result!: ReturnType<typeof useFeedEmptyAction>
  await mountSuspended(defineComponent({
    setup() {
      result = useFeedEmptyAction(feed, filter, authed)
      return () => null
    }
  }))
  return { ...result, feed, filter, authed }
}

describe('useFeedEmptyAction', () => {
  it('offers nothing while the feed has posts', async () => {
    const { action, label } = await setup({ items: [{}] })
    expect(action.value).toBeNull()
    expect(label.value).toBeUndefined()
  })

  it('offers to write the first post when nothing was posted at all', async () => {
    const { action, label } = await setup()
    expect(action.value).toBe('compose')
    expect(label.value).toBe('New post')
  })

  it.each(['friends', 'following'])('offers to find people when %s runs dry', async (mode) => {
    const { action, label } = await setup({ mode })
    expect(action.value).toBe('people')
    expect(label.value).toBe('Find people to follow')
  })

  it('offers to join when signed out', async () => {
    const { action, label } = await setup({ authed: false })
    expect(action.value).toBe('signup')
    expect(label.value).toBeTruthy()
  })

  // A filter is the reason before anything else: lifting it is what refills the feed.
  it.each([
    ['a hashtag', { tag: 'btc' }],
    ['a friend tag', { friendTag: 'family', mode: 'friends' }],
    ['a widget filter', { filter: { widgetsOnly: true, category: null } }],
    ['a filter, even signed out', { tag: 'btc', authed: false }]
  ] as const)('offers to clear the filters when %s narrowed it', async (_name, over) => {
    const { action, label } = await setup(over as Parameters<typeof setup>[0])
    expect(action.value).toBe('clear')
    expect(label.value).toBe('Clear filters')
  })

  it('follows the feed as it fills', async () => {
    const { action, feed } = await setup()
    expect(action.value).toBe('compose')
    feed.items.value = [{}]
    expect(action.value).toBeNull()
  })
})
