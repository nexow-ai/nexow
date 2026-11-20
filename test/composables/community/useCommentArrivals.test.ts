// @vitest-environment node
//
// useCommentArrivals: what an open thread does when comments land.
//
// The pill ("2 new comments") must count ONLY what a reader could have missed:
// someone else's comment, arriving live, while the end of the thread was off
// screen. Three things look like arrivals and are not — the first window, the
// older pages "show earlier" walks back to, and the viewer's own comment — and
// each would turn the pill into noise.
//
// The "…" bubble is announced by the live stream a beat before the row is read
// back; it must not blink (a minimum) and must not stay forever when the comment
// it announced never shows (a maximum).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import {
  INCOMING_MAX_MS,
  INCOMING_MIN_MS,
  useIncomingComment,
  useUnreadComments
} from '~/composables/community/useCommentArrivals'
import type { CommunityComment } from '~/types/profileFeed'
import type { LiveEvent } from '~/utils/community/liveActivity'

function comment(id: string, minute: number, profileId = 'other'): CommunityComment {
  return {
    id,
    post_id: 'p1',
    profile_id: profileId,
    parent_id: null,
    body: id,
    created_at: new Date(Date.UTC(2026, 7, 1, 10, minute)).toISOString()
  } as CommunityComment
}

describe('useUnreadComments', () => {
  const comments = ref<CommunityComment[]>([])
  const viewerId = ref<string | null>('me')
  const atBottom = ref(true)
  const arrivals: Array<{ ids: string[], read: boolean }> = []
  let scope: EffectScope
  let unread: ReturnType<typeof useUnreadComments>

  beforeEach(() => {
    comments.value = []
    viewerId.value = 'me'
    atBottom.value = true
    arrivals.length = 0
    scope = effectScope()
    unread = scope.run(() => useUnreadComments({
      comments,
      viewerId,
      atBottom,
      onArrive: (arrived, read) => arrivals.push({ ids: arrived.map((c) => c.id), read })
    }))!
  })

  afterEach(() => scope.stop())

  async function land(...list: CommunityComment[]) {
    comments.value = list
    await nextTick()
  }

  it('does not count the first window, whenever it lands', async () => {
    atBottom.value = false
    await land(comment('a', 1), comment('b', 2))
    unread.prime()

    expect(unread.unreadCount.value).toBe(0)
    expect(arrivals).toEqual([])
  })

  it('counts someone else\'s comment that arrives while the reader is further up', async () => {
    await land(comment('a', 1))
    unread.prime()
    atBottom.value = false
    await nextTick()

    await land(comment('a', 1), comment('b', 2))
    await land(comment('a', 1), comment('b', 2), comment('c', 3))

    expect(unread.unreadIds.value).toEqual(['b', 'c'])
    expect(arrivals).toEqual([{ ids: ['b'], read: false }, { ids: ['c'], read: false }])
  })

  it('lets a comment simply appear when the reader is at the bottom', async () => {
    await land(comment('a', 1))
    unread.prime()

    await land(comment('a', 1), comment('b', 2))

    expect(unread.unreadCount.value).toBe(0)
    expect(arrivals).toEqual([{ ids: ['b'], read: true }])
  })

  it('never counts the viewer\'s own comment', async () => {
    unread.prime()
    atBottom.value = false
    await nextTick()

    await land(comment('mine', 2, 'me'))

    expect(unread.unreadCount.value).toBe(0)
    expect(arrivals).toEqual([])
  })

  it('does not mistake older pages ("show earlier") for arrivals', async () => {
    await land(comment('c', 10), comment('d', 11))
    unread.prime()
    atBottom.value = false
    await nextTick()

    await land(comment('a', 1), comment('b', 2), comment('c', 10), comment('d', 11))

    expect(unread.unreadCount.value).toBe(0)
  })

  it('clears when the bottom is reached, and one by one as comments are seen', async () => {
    unread.prime()
    atBottom.value = false
    await nextTick()
    await land(comment('a', 1), comment('b', 2))
    expect(unread.unreadCount.value).toBe(2)

    unread.markRead('a')
    expect(unread.unreadIds.value).toEqual(['b'])

    atBottom.value = true
    await nextTick()
    expect(unread.unreadCount.value).toBe(0)
  })

  it('forgets an unread comment that is deleted', async () => {
    unread.prime()
    atBottom.value = false
    await nextTick()
    await land(comment('a', 1), comment('b', 2))

    await land(comment('b', 2))

    expect(unread.unreadIds.value).toEqual(['b'])
  })
})

describe('useIncomingComment', () => {
  const viewerId = ref<string | null>('me')
  let scope: EffectScope
  let emit: (event: Partial<LiveEvent>) => void
  let off: () => void
  let bubble: ReturnType<typeof useIncomingComment>

  beforeEach(() => {
    vi.useFakeTimers()
    off = vi.fn<() => void>()
    scope = effectScope()
    bubble = scope.run(() => useIncomingComment({
      viewerId,
      subscribe: (listener) => {
        emit = (event) => listener({ type: 'comment', postId: 'p1', actorId: 'other', ...event } as LiveEvent)
        return off
      }
    }))!
  })

  afterEach(() => {
    scope.stop()
    vi.useRealTimers()
  })

  it('shows for someone else\'s comment and holds a minimum once it has landed', () => {
    emit({})
    expect(bubble.incoming.value).toBe(true)

    vi.advanceTimersByTime(200)
    bubble.settle()
    vi.advanceTimersByTime(INCOMING_MIN_MS - 201)
    expect(bubble.incoming.value).toBe(true)
    vi.advanceTimersByTime(2)
    expect(bubble.incoming.value).toBe(false)
  })

  it('gives up when the comment never lands', () => {
    emit({})
    vi.advanceTimersByTime(INCOMING_MAX_MS - 1)
    expect(bubble.incoming.value).toBe(true)
    vi.advanceTimersByTime(2)
    expect(bubble.incoming.value).toBe(false)
  })

  it('ignores the viewer\'s own comment, blocked actors and other activity', () => {
    emit({ actorId: 'me' })
    emit({ muted: true })
    emit({ type: 'like' })
    emit({ type: 'uncomment' })

    expect(bubble.incoming.value).toBe(false)
  })
})
