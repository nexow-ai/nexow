// The realtime bridges are module-level singletons filtered on `user_id=eq.<uid>`.
//
// An account switch moves useSupabaseUser() straight from A to B — it never passes through
// null — so the auth plugin's watcher calls start(B) while a channel for A is still open.
// The old `if (channel) return` guard made that a no-op: the channel stayed bound to A, and
// the account you just switched INTO silently received no live updates (no cross-device
// "updates available", no bot signals) until a full page reload.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useSyncRealtime } from '~/composables/account/useSyncRealtime'

const h = vi.hoisted(() => {
  interface Ch {
    topic: string
    filter?: string
    removed?: boolean
  }
  const channels: Ch[] = []
  const client = {
    channel(topic: string) {
      const ch: Ch = { topic }
      channels.push(ch)
      const api = {
        on(_evt: string, opts: { filter?: string }) {
          ch.filter = opts.filter
          return api
        },
        subscribe() {
          return ch
        }
      }
      return api
    },
    removeChannel(ch: Ch) {
      ch.removed = true
    }
  }
  return { client, channels, reset: () => (channels.length = 0) }
})

mockNuxtImport('useSupabaseClient', () => () => h.client)
mockNuxtImport('useSync', () => () => ({ onRemoteRevision: vi.fn() }))

/** The live (not-yet-removed) channels. */
function live() {
  return h.channels.filter((c) => !c.removed)
}

describe('sync realtime channel follows the active account', () => {
  beforeEach(() => {
    useSyncRealtime().stop()
    h.reset()
  })

  it('subscribes filtered on the signed-in user', () => {
    useSyncRealtime().start('alice')
    expect(live()).toHaveLength(1)
    expect(live()[0]!.filter).toBe('user_id=eq.alice')
  })

  it('re-subscribes on an account switch — the old filter must not survive', () => {
    const rt = useSyncRealtime()
    rt.start('alice')
    rt.start('bob') // the switch: user goes alice → bob, never through null

    // Exactly one live channel, and it listens for BOB.
    expect(live()).toHaveLength(1)
    expect(live()[0]!.filter).toBe('user_id=eq.bob')
    // Alice's channel was torn down, not leaked.
    expect(h.channels.find((c) => c.filter === 'user_id=eq.alice')?.removed).toBe(true)
  })

  it('is idempotent for the same user (no channel churn on re-renders)', () => {
    const rt = useSyncRealtime()
    rt.start('alice')
    rt.start('alice')
    rt.start('alice')
    expect(h.channels).toHaveLength(1)
  })
})
