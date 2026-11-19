// What a comment thread does when comments arrive while it is open.
//
// `useUnreadComments` — the "2 new comments" pill. A comment that lands live while
// the reader is NOT at the bottom of the thread is unread until it has been on
// screen (or the bottom is reached); one that lands while they are at the bottom
// just appears. The viewer's own comments never count, and neither does anything
// that was merely loaded: the first window, and the older pages "show earlier"
// walks back to (they are older than what is already known, so not arrivals).
//
// `useIncomingComment` — the "…" bubble in the composer. The `community:live`
// stream names a comment the moment it is written, a beat before the thread has
// re-read the row; the bubble covers that beat so the comment has somewhere to
// come from. It used to float over the post as a 💬 (CommunityReactionBurst).
//
// Vue-only on purpose (no auto-imports), like useChatScroll: both are driven by
// plain refs and callbacks so they can be tested without a DOM.

import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { CommunityComment } from '~/types/profileFeed'
import type { LiveEvent } from '~/utils/community/liveActivity'

export interface UnreadCommentsOptions {
  comments: Ref<CommunityComment[]>
  viewerId: Ref<string | null | undefined>
  /** Whether the end of the thread is on screen right now. */
  atBottom: Ref<boolean>
  /** Someone else's comments just landed live (`read` = the reader was at the bottom). */
  onArrive?: (arrived: CommunityComment[], read: boolean) => void
}

export function useUnreadComments(options: UnreadCommentsOptions) {
  const { comments, viewerId, atBottom } = options
  const unreadIds = ref<string[]>([])
  const known = new Set<string>()
  let newestAt = Number.NEGATIVE_INFINITY
  let primed = false

  function absorb(list: CommunityComment[]): CommunityComment[] {
    const fresh: CommunityComment[] = []
    const floor = newestAt
    for (const comment of list) {
      if (known.has(comment.id)) continue
      known.add(comment.id)
      const at = Date.parse(comment.created_at)
      // Older than what was already here = history paged in, not an arrival.
      if (Number.isFinite(at) && at > floor) fresh.push(comment)
      if (Number.isFinite(at) && at > newestAt) newestAt = at
    }
    return fresh
  }

  /** The first window is in: from here on, a comment that shows up is an arrival. */
  function prime() {
    absorb(comments.value)
    primed = true
  }

  function markRead(id: string) {
    if (unreadIds.value.includes(id)) unreadIds.value = unreadIds.value.filter((entry) => entry !== id)
  }

  function clear() {
    if (unreadIds.value.length) unreadIds.value = []
  }

  watch(comments, (list) => {
    const fresh = absorb(list)
    // A deleted comment can't stay unread.
    if (unreadIds.value.length) {
      const present = new Set(list.map((comment) => comment.id))
      if (unreadIds.value.some((id) => !present.has(id))) {
        unreadIds.value = unreadIds.value.filter((id) => present.has(id))
      }
    }
    if (!primed) return
    const arrived = fresh.filter((comment) => comment.profile_id !== viewerId.value)
    if (!arrived.length) return
    const read = atBottom.value
    if (!read) unreadIds.value = [...unreadIds.value, ...arrived.map((comment) => comment.id)]
    options.onArrive?.(arrived, read)
  })

  watch(atBottom, (bottom) => { if (bottom) clear() })

  return {
    unreadIds,
    unreadCount: computed(() => unreadIds.value.length),
    prime,
    markRead,
    clear
  }
}

/** How long the bubble stays at least — a blink reads as a glitch. */
export const INCOMING_MIN_MS = 900
/** …and at most, when the comment it announced never shows (deleted, filtered). */
export const INCOMING_MAX_MS = 4000

export interface IncomingCommentOptions {
  viewerId: Ref<string | null | undefined>
  /** Subscribe to the post's live events; returns the unsubscribe. */
  subscribe: (listener: (event: LiveEvent) => void) => () => void
}

export function useIncomingComment(options: IncomingCommentOptions) {
  const incoming = ref(false)
  let shownAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  function hideIn(ms: number) {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      incoming.value = false
    }, ms)
  }

  const off = options.subscribe((event) => {
    // Muted = someone the viewer blocked; their own comment needs no announcing.
    if (event.type !== 'comment' || event.muted || event.actorId === options.viewerId.value) return
    if (!incoming.value) shownAt = Date.now()
    incoming.value = true
    hideIn(INCOMING_MAX_MS)
  })

  /** The announced comment is in the thread: let the bubble finish its minimum. */
  function settle() {
    if (incoming.value) hideIn(Math.max(0, INCOMING_MIN_MS - (Date.now() - shownAt)))
  }

  onBeforeUnmount(() => {
    off()
    if (timer) clearTimeout(timer)
  })

  return { incoming, settle }
}
