// Scroll behaviour for a message thread.
//
// The threads used to call scrollToBottom() on every new message and every
// typing ping, unconditionally — scroll up to read history and the next line
// (or the peer merely starting to type) yanked you back down. `follow()` only
// sticks to the bottom when you were already there; when you aren't, the
// caller shows a "jump to latest" affordance instead.
//
// `prepend()` is the mirror case: loading older history grows the list at the
// TOP, so the viewport has to be re-anchored or the content jumps under the
// reader's eyes.

import { nextTick, ref } from 'vue'

/** How close to the bottom still counts as "at the bottom" (px). */
const STICK_THRESHOLD = 96

export function useChatScroll() {
  const el = ref<HTMLElement | null>(null)
  const atBottom = ref(true)
  // Set across a prepend so the list-grew watcher can't fire follow() and undo
  // the re-anchoring we're in the middle of doing.
  let prepending = false

  function distanceFromBottom(node: HTMLElement): number {
    return node.scrollHeight - node.scrollTop - node.clientHeight
  }

  function onScroll() {
    const node = el.value
    if (node) atBottom.value = distanceFromBottom(node) <= STICK_THRESHOLD
  }

  function scrollToBottom(behavior: ScrollBehavior = 'auto') {
    void nextTick(() => {
      const node = el.value
      if (!node) return
      node.scrollTo({ top: node.scrollHeight, behavior })
      atBottom.value = true
    })
  }

  /** Stick to the bottom for new content, but only if the reader is there. */
  function follow() {
    if (!prepending && atBottom.value) scrollToBottom()
  }

  /** Run a prepend (older history) keeping the reader's viewport anchored. */
  async function prepend(load: () => Promise<void>): Promise<void> {
    prepending = true
    try {
      const node = el.value
      const before = node ? node.scrollHeight - node.scrollTop : 0
      await load()
      await nextTick()
      const after = el.value
      if (after) after.scrollTop = after.scrollHeight - before
    } finally {
      prepending = false
    }
  }

  return { el, atBottom, onScroll, scrollToBottom, follow, prepend }
}
