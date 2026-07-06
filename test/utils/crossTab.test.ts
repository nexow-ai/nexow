// @vitest-environment nuxt
//
// The cross-tab BroadcastChannel primitive (#40): another tab's broadcast reaches
// this tab's subscriber, filtered by store; and a channel never delivers a message
// to the instance that posted it (so the wiring is loop-free within one tab).
// Node provides BroadcastChannel globally, and a second `new BroadcastChannel(...)`
// stands in for "another tab".

import { describe, it, expect, vi } from 'vitest'
import { broadcastStoreChange, onStoreChange } from '~/utils/persistence/crossTab'

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('crossTab', () => {
  it('fires the subscriber when another tab broadcasts the same store', async () => {
    const cb = vi.fn()
    const off = onStoreChange('links', cb)
    const otherTab = new BroadcastChannel('nexow-crosstab')

    otherTab.postMessage({ store: 'links' })
    await tick()
    expect(cb).toHaveBeenCalledTimes(1)

    // A different store is ignored.
    otherTab.postMessage({ store: 'library' })
    await tick()
    expect(cb).toHaveBeenCalledTimes(1)

    off()
    otherTab.postMessage({ store: 'links' })
    await tick()
    expect(cb).toHaveBeenCalledTimes(1) // unsubscribed → no more deliveries

    otherTab.close()
  })

  it('does not deliver a tab its own broadcast (loop-free)', async () => {
    const cb = vi.fn()
    const off = onStoreChange('links', cb)
    broadcastStoreChange('links') // same module channel that onStoreChange listens on
    await tick()
    expect(cb).not.toHaveBeenCalled()
    off()
  })
})
