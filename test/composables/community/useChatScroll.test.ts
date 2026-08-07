// @vitest-environment node
//
// useChatScroll: the scroll contract of a message thread.
//
// Two regressions live here, both called out in the source. (1) Threads used to
// scroll to the bottom on every new message and every typing ping, so reading
// history was impossible — `follow()` must stick ONLY when the reader is already
// at the bottom. (2) Loading older history grows the list at the TOP, so
// `prepend()` has to re-anchor the viewport, and the "list grew" watcher must not
// be able to fire `follow()` mid-prepend and undo it.
//
// The composable only ever touches scrollTop / scrollHeight / clientHeight /
// scrollTo on its element, so a hand-built node is the honest fixture: happy-dom
// reports every scroll metric as 0, which would make the threshold maths vacuous.

import { describe, it, expect, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { useChatScroll } from '~/composables/community/useChatScroll'

interface FakeNode {
  scrollHeight: number
  scrollTop: number
  clientHeight: number
  scrollTo: (opts: ScrollToOptions) => void
  calls: ScrollToOptions[]
}

function fakeNode(init: { scrollHeight?: number, scrollTop?: number, clientHeight?: number } = {}): FakeNode {
  const node: FakeNode = {
    scrollHeight: init.scrollHeight ?? 1000,
    scrollTop: init.scrollTop ?? 0,
    clientHeight: init.clientHeight ?? 400,
    calls: [],
    scrollTo(opts: ScrollToOptions) {
      node.calls.push(opts)
      if (typeof opts.top === 'number') node.scrollTop = opts.top
    }
  }
  return node
}

let scroll: ReturnType<typeof useChatScroll>

function attach(node: FakeNode): void {
  scroll.el.value = node as unknown as HTMLElement
}

describe('useChatScroll', () => {
  beforeEach(() => {
    scroll = useChatScroll()
  })

  it('treats the last 96px as "at the bottom" and anything above it as reading history', () => {
    // distanceFromBottom = 1000 - scrollTop - 400.
    const node = fakeNode({ scrollHeight: 1000, clientHeight: 400, scrollTop: 504 })
    attach(node)

    scroll.onScroll()
    expect(scroll.atBottom.value).toBe(true)

    node.scrollTop = 503 // one pixel past the threshold
    scroll.onScroll()
    expect(scroll.atBottom.value).toBe(false)

    node.scrollTop = 600 // pinned to the very bottom
    scroll.onScroll()
    expect(scroll.atBottom.value).toBe(true)
  })

  it('onScroll leaves the flag alone when no element is mounted', () => {
    scroll.el.value = null
    scroll.onScroll()
    expect(scroll.atBottom.value).toBe(true)
  })

  it('follow() sticks to the bottom for the reader who is there', async () => {
    const node = fakeNode({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 })
    attach(node)
    scroll.onScroll()

    node.scrollHeight = 1200 // a new message arrived
    scroll.follow()
    await nextTick()

    expect(node.calls).toEqual([{ top: 1200, behavior: 'auto' }])
    expect(node.scrollTop).toBe(1200)
    expect(scroll.atBottom.value).toBe(true)
  })

  it('follow() does NOT yank a reader who has scrolled up back down', async () => {
    const node = fakeNode({ scrollHeight: 1000, scrollTop: 0, clientHeight: 400 })
    attach(node)
    scroll.onScroll()
    expect(scroll.atBottom.value).toBe(false)

    scroll.follow()
    await nextTick()

    expect(node.calls).toEqual([])
    expect(node.scrollTop).toBe(0)
  })

  it('prepend() re-anchors the viewport so older history does not jump the reader', async () => {
    const node = fakeNode({ scrollHeight: 1000, scrollTop: 200, clientHeight: 400 })
    attach(node)
    // 800px of content sat below the fold; that distance must survive the growth.
    await scroll.prepend(async () => { node.scrollHeight = 1800 })

    expect(node.scrollTop).toBe(1000)
    expect(node.scrollHeight - node.scrollTop).toBe(800)
  })

  it('a follow() racing the prepend cannot undo the re-anchoring', async () => {
    const node = fakeNode({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 })
    attach(node)
    scroll.onScroll()
    expect(scroll.atBottom.value).toBe(true) // the "list grew" watcher WILL call follow()

    await scroll.prepend(async () => {
      node.scrollHeight = 1600
      scroll.follow()
    })

    // No scrollTo was ever issued: follow() bailed on the prepending flag.
    expect(node.calls).toEqual([])
    expect(node.scrollTop).toBe(1200)
  })

  it('prepend() clears its guard even when the load fails, so following resumes', async () => {
    const node = fakeNode({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 })
    attach(node)
    scroll.onScroll()

    await expect(scroll.prepend(async () => { throw new Error('offline') })).rejects.toThrow('offline')

    scroll.follow()
    await nextTick()
    expect(node.calls).toHaveLength(1)
  })

  it('prepend() still runs the load when the thread is not mounted', async () => {
    scroll.el.value = null
    let ran = false
    await scroll.prepend(async () => { ran = true })
    expect(ran).toBe(true)
  })

  it('scrollToBottom() forwards the behaviour and re-arms following', async () => {
    const node = fakeNode({ scrollHeight: 1000, scrollTop: 0, clientHeight: 400 })
    attach(node)
    scroll.onScroll()
    expect(scroll.atBottom.value).toBe(false)

    scroll.scrollToBottom('smooth')
    await nextTick()

    expect(node.calls).toEqual([{ top: 1000, behavior: 'smooth' }])
    expect(scroll.atBottom.value).toBe(true)
  })

  it('scrollToBottom() is a no-op once the thread has unmounted', async () => {
    scroll.el.value = null
    scroll.scrollToBottom()
    await nextTick()
    expect(scroll.atBottom.value).toBe(true)
  })
})
