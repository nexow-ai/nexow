// useBots' realtime feed: the fleet list has two remote writers (the account's other
// devices and the server executor) and used to observe neither — the panel rendered a
// snapshot taken when it was last opened. These cover the subscription itself, the
// "don't query for a fleet nobody asked for" gate, the coalescing, and the rebind on
// an account switch (a channel filtered on the previous user delivers nothing).

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useBots } from '~/composables/bots/useBots'

const state = {
  rows: [] as unknown[],
  selects: 0,
  channels: [] as string[],
  bindings: [] as Array<Record<string, unknown>>
}

let subscribeCb: ((status: string) => void) | null = null

const channelMock = {
  on: vi.fn((_event: string, _opts: Record<string, unknown>, _cb?: (p: any) => void) => {
    state.bindings.push(opts)
    return channelMock
  }),
  subscribe: vi.fn((cb?: (status: string) => void) => {
    subscribeCb = cb ?? null
    return channelMock
  })
}

const client = {
  from: vi.fn(() => {
    const chain = {
      select: () => {
        state.selects++
        return chain
      },
      order: () => Promise.resolve({ data: state.rows, error: null })
    }
    return chain
  }),
  channel: vi.fn((topic: string) => {
    state.channels.push(topic)
    return channelMock
  }),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => ref({ sub: 'u1' }))
// Signed OUT for the auth-lifecycle plugins (bots-live, bot-signals,
// agent-deployments) so they don't open their own channels against this file's
// bots-shaped client mock; the cases below drive start()/stop() directly.
mockNuxtImport('useAuth', () => () => ({ userId: ref(''), isAuthenticated: ref(false) }))

function flush(ms = 0) {
  return new Promise((r) => setTimeout(r, ms))
}

/** The postgres_changes handler the composable bound (bindings carry no callback). */
function emitChange() {
  const handler = channelMock.on.mock.calls[0]?.[2] as ((p: unknown) => void) | undefined
  handler?.({ new: { id: 'b1' } })
}

describe('useBots realtime feed', () => {
  beforeEach(() => {
    useBots().stop()
    useBots().loaded.value = false
    state.rows = []
    state.selects = 0
    state.channels = []
    state.bindings = []
    subscribeCb = null
    vi.clearAllMocks()
  })

  it('subscribes filtered on the account and ignores an empty user id', () => {
    const { start } = useBots()
    start('')
    expect(client.channel).not.toHaveBeenCalled()

    start('u1')
    expect(state.channels[0]).toMatch(/^bots:u1:/)
    expect(state.bindings[0]).toMatchObject({
      event: '*',
      schema: 'public',
      table: 'bots',
      filter: 'user_id=eq.u1'
    })
  })

  it('does not fetch for a fleet this tab never loaded', async () => {
    const { start } = useBots()
    start('u1')
    emitChange()
    subscribeCb?.('SUBSCRIBED')
    await flush(300)
    // The panel's own load() reads the fresh rows whenever it first opens.
    expect(state.selects).toBe(0)
  })

  it('re-reads the fleet once for a burst of remote changes', async () => {
    const store = useBots()
    store.start('u1')
    await store.load()
    expect(state.selects).toBe(1)

    emitChange()
    emitChange()
    emitChange()
    await flush(300)
    expect(state.selects).toBe(2)
  })

  it('re-reads on every (re)subscribe — realtime never replays what a dead socket missed', async () => {
    const store = useBots()
    store.start('u1')
    await store.load()
    state.selects = 0

    subscribeCb?.('SUBSCRIBED')
    await flush(300)
    expect(state.selects).toBe(1)
  })

  it('rebinds on an account switch instead of keeping a channel filtered on the old user', () => {
    const { start } = useBots()
    start('u1')
    start('u2')
    expect(client.removeChannel).toHaveBeenCalled()
    expect(state.channels[1]).toMatch(/^bots:u2:/)
    expect(state.bindings[1]).toMatchObject({ filter: 'user_id=eq.u2' })
  })
})
