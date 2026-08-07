// @vitest-environment node
//
// useDmPresence: the shared "who is online" presence channel behind the DM
// surface.
//
// Node environment: the composable needs no DOM and mounts nothing, and the
// Nuxt auto-import transform still runs here, so `mockNuxtImport` swaps
// useSupabaseClient/useAuth without paying for a full Nuxt boot.
//
// It is a module singleton with a hand-rolled reference count, and that is the
// whole risk: the Messages tab and the open chat both start()/stop() it, so a
// naive teardown would drop the channel out from under whichever surface is
// still open, and every avatar would silently go grey. These cases pin the
// refcount, the sign-out gate, the track-on-SUBSCRIBED handshake, and the
// rebuild of the online set from the raw presence state (which is keyed by
// presence key, with a list of metas per key).

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useDmPresence } from '~/composables/community/useDmPresence'

type PresenceState = Record<string, Array<{ uid?: string }>>

const { authMock } = vi.hoisted(() => ({
  authMock: { userId: { value: 'viewer-1' as string | null } }
}))

const state = {
  presence: {} as PresenceState,
  topics: [] as string[],
  configs: [] as Array<Record<string, unknown> | undefined>,
  bound: [] as string[]
}

/** presence handlers by event name ('sync' | 'join' | 'leave'). */
let handlers: Record<string, Array<() => void>> = {}
let subscribeCb: ((status: string) => void) | null = null

const channelMock = {
  on: vi.fn((type: string, opts: { event: string }, cb: () => void) => {
    state.bound.push(`${type}:${opts.event}`)
    ;(handlers[opts.event] ??= []).push(cb)
    return channelMock
  }),
  subscribe: vi.fn((cb: (status: string) => void) => {
    subscribeCb = cb
    return channelMock
  }),
  presenceState: vi.fn(() => state.presence),
  track: vi.fn(async (_meta: { uid: string }) => 'ok')
}

const client = {
  channel: vi.fn((topic: string, config?: Record<string, unknown>) => {
    state.topics.push(topic)
    state.configs.push(config)
    return channelMock
  }),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)

/** Fire one of the bound presence events. */
function emit(event: 'sync' | 'join' | 'leave'): void {
  for (const cb of handlers[event] ?? []) cb()
}

describe('useDmPresence', () => {
  beforeEach(() => {
    // Singleton: drain the refcount so the previous test's channel is really gone.
    const { stop } = useDmPresence()
    for (let i = 0; i < 5; i++) stop()

    authMock.userId.value = 'viewer-1'
    state.presence = {}
    state.topics = []
    state.configs = []
    state.bound = []
    handlers = {}
    subscribeCb = null
    vi.clearAllMocks()
  })

  it('stays off the channel while signed out', () => {
    authMock.userId.value = null
    const presence = useDmPresence()
    presence.start()

    expect(client.channel).not.toHaveBeenCalled()
    expect(presence.isOnline('anyone')).toBe(false)
  })

  it('joins the one shared topic keyed by the viewer and only tracks once SUBSCRIBED', () => {
    const presence = useDmPresence()
    presence.start()

    expect(state.topics).toEqual(['dm-presence'])
    expect(state.configs[0]).toEqual({ config: { presence: { key: 'viewer-1' } } })
    expect(state.bound).toEqual(['presence:sync', 'presence:join', 'presence:leave'])

    // Nothing is announced until the socket confirms the subscription.
    expect(channelMock.track).not.toHaveBeenCalled()
    subscribeCb?.('CHANNEL_ERROR')
    expect(channelMock.track).not.toHaveBeenCalled()

    subscribeCb?.('SUBSCRIBED')
    expect(channelMock.track).toHaveBeenCalledWith({ uid: 'viewer-1' })
  })

  it('rebuilds the online set from every meta on the channel, ignoring metas with no uid', () => {
    const presence = useDmPresence()
    presence.start()

    state.presence = {
      'viewer-1': [{ uid: 'viewer-1' }],
      'peer-a': [{ uid: 'peer-a' }, { uid: 'peer-a' }], // two tabs, one person
      'peer-b': [],
      'ghost': [{}]
    }
    emit('sync')

    expect(presence.onlineCount.value).toBe(2)
    expect(presence.isOnline('peer-a')).toBe(true)
    expect(presence.isOnline('peer-b')).toBe(false)
    expect(presence.isOnline(null)).toBe(false)
    expect(presence.isOnline(undefined)).toBe(false)

    // A leave shrinks the set rather than leaving a stale green dot behind.
    state.presence = { 'viewer-1': [{ uid: 'viewer-1' }] }
    emit('leave')
    expect(presence.onlineCount.value).toBe(1)
    expect(presence.isOnline('peer-a')).toBe(false)

    state.presence = { 'viewer-1': [{ uid: 'viewer-1' }], 'peer-c': [{ uid: 'peer-c' }] }
    emit('join')
    expect(presence.isOnline('peer-c')).toBe(true)
  })

  it('reference counts: the second surface reuses the channel and the first stop() keeps it alive', () => {
    const tab = useDmPresence()
    const chat = useDmPresence()
    tab.start()
    chat.start()
    expect(client.channel).toHaveBeenCalledTimes(1)

    state.presence = { 'peer-a': [{ uid: 'peer-a' }] }
    emit('sync')

    tab.stop()
    expect(client.removeChannel).not.toHaveBeenCalled()
    expect(chat.isOnline('peer-a')).toBe(true)

    chat.stop()
    expect(client.removeChannel).toHaveBeenCalledTimes(1)
    expect(client.removeChannel).toHaveBeenCalledWith(channelMock)
    expect(chat.onlineCount.value).toBe(0)
  })

  it('an unbalanced stop() cannot drive the refcount negative and strand the next start()', () => {
    const presence = useDmPresence()
    presence.stop()
    presence.stop()

    presence.start()
    expect(client.channel).toHaveBeenCalledTimes(1)

    presence.stop()
    expect(client.removeChannel).toHaveBeenCalledTimes(1)
  })
})
