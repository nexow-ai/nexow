// @vitest-environment nuxt
//
// The cross-tab BroadcastChannel primitive (#40): another tab's broadcast reaches
// this tab's subscriber, filtered by store; and a channel never delivers a message
// to the instance that posted it (so the wiring is loop-free within one tab).
//
// We install a deterministic, spec-correct fake BroadcastChannel rather than lean on
// the environment's: happy-dom keeps a PROCESS-GLOBAL channel registry keyed by name,
// so channels left open by earlier test files leak into this one and break delivery
// (observed as self-echo + no cross-instance delivery under the full suite, while the
// file passes in isolation). The fake gives correct semantics regardless of run order.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  broadcastStoreChange,
  notifyLocalChange,
  onStoreChange,
  onLocalStoreChange,
  __resetCrossTabChannel
} from '~/utils/persistence/crossTab'
import { setRealtimeSyncEnabled } from '~/sync/realtimePref'

const tick = () => new Promise((r) => setTimeout(r, 0))

// Minimal BroadcastChannel: instances sharing a name form a group; postMessage
// delivers to every peer in the group EXCEPT the poster (the spec's loop-free rule).
class FakeBroadcastChannel {
  static groups = new Map<string, Set<FakeBroadcastChannel>>()
  name: string
  private listeners = new Set<(e: MessageEvent) => void>()
  constructor(name: string) {
    this.name = name
    let g = FakeBroadcastChannel.groups.get(name)
    if (!g) FakeBroadcastChannel.groups.set(name, (g = new Set()))
    g.add(this)
  }
  postMessage(data: unknown) {
    for (const peer of FakeBroadcastChannel.groups.get(this.name) ?? []) {
      if (peer === this) continue
      const e = { data } as MessageEvent
      for (const l of peer.listeners) l(e)
    }
  }
  addEventListener(_type: 'message', cb: (e: MessageEvent) => void) {
    this.listeners.add(cb)
  }
  removeEventListener(_type: 'message', cb: (e: MessageEvent) => void) {
    this.listeners.delete(cb)
  }
  close() {
    FakeBroadcastChannel.groups.get(this.name)?.delete(this)
    this.listeners.clear()
  }
}

describe('crossTab', () => {
  beforeEach(() => {
    FakeBroadcastChannel.groups.clear()
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)
    __resetCrossTabChannel() // adopt the fake on next use, dropping any real channel
    setRealtimeSyncEnabled(true) // default; some tests flip it off
  })
  afterEach(() => {
    __resetCrossTabChannel()
    setRealtimeSyncEnabled(true)
    vi.unstubAllGlobals()
  })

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

  it('passes the item id through so per-item receivers can filter', async () => {
    const cb = vi.fn()
    const off = onStoreChange('widgets', cb)
    const otherTab = new BroadcastChannel('nexow-crosstab')

    otherTab.postMessage({ store: 'widgets', id: 'w-1' })
    await tick()
    expect(cb).toHaveBeenCalledWith('w-1')

    // A whole-store ping (no id) still fires, with id undefined.
    otherTab.postMessage({ store: 'widgets' })
    await tick()
    expect(cb).toHaveBeenLastCalledWith(undefined)

    off()
    otherTab.close()
  })

  it('routes each library store independently (library vs groups)', async () => {
    const onLibrary = vi.fn()
    const onGroups = vi.fn()
    const offL = onStoreChange('library', onLibrary)
    const offG = onStoreChange('groups', onGroups)
    const otherTab = new BroadcastChannel('nexow-crosstab')

    otherTab.postMessage({ store: 'groups' })
    await tick()
    expect(onGroups).toHaveBeenCalledTimes(1)
    expect(onLibrary).not.toHaveBeenCalled()

    otherTab.postMessage({ store: 'library' })
    await tick()
    expect(onLibrary).toHaveBeenCalledTimes(1)
    expect(onGroups).toHaveBeenCalledTimes(1)

    offL()
    offG()
    otherTab.close()
  })

  it('fans a local broadcast out to same-tab subscribers (BroadcastChannel does not self-deliver)', async () => {
    const local = vi.fn()
    const off = onLocalStoreChange(local)
    broadcastStoreChange('widgets', 'w-9')
    // Fan-out is synchronous; the same-tab subscriber gets no args (id is for peers).
    expect(local).toHaveBeenCalledTimes(1)
    notifyLocalChange()
    expect(local).toHaveBeenCalledTimes(2)
    off()
    broadcastStoreChange('links')
    expect(local).toHaveBeenCalledTimes(2) // unsubscribed
  })

  it('goes silent — cross-tab, self-deliver, and local fan-out — when Realtime sync is off', async () => {
    setRealtimeSyncEnabled(false)
    const peer = vi.fn()
    const local = vi.fn()
    const offPeer = onStoreChange('library', peer)
    const offLocal = onLocalStoreChange(local)
    const otherTab = new BroadcastChannel('nexow-crosstab')

    // A local broadcast neither posts to peers nor fans out locally.
    broadcastStoreChange('library')
    notifyLocalChange()
    await tick()
    expect(local).not.toHaveBeenCalled()

    // An incoming message from another tab is suppressed at the receiver too.
    otherTab.postMessage({ store: 'library' })
    await tick()
    expect(peer).not.toHaveBeenCalled()

    offPeer()
    offLocal()
    otherTab.close()
  })
})
