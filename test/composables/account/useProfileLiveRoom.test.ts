// useProfileLiveRoom: the ephemeral presence/reaction layer on a public profile.
//
// The contract worth pinning down is the one the source comments call out:
// broadcast is opened with `self: false` BECAUSE the sender pushes its own
// floating event locally — get either half wrong and every emoji either doubles
// or never appears for the person who sent it. Around that sit the rules that
// keep the room cheap and honest: anon visitors receive but never track or
// broadcast, cursor sends are throttled to one frame per 40ms carrying the LAST
// position, a viewer never renders its own cursor, stale cursors are swept, and
// leaving a profile tears the whole channel down instead of leaking it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick, ref, type Ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useProfileLiveRoom } from '~/composables/account/useProfileLiveRoom'

type Payload = Record<string, unknown>

const authState = {
  userId: ref<string | null>('viewer-1'),
  isAuthenticated: ref(true),
  profile: ref<Record<string, unknown> | null>({
    display_name: 'Ada', username: 'ada', avatar_url: 'https://cdn.test/a.png'
  })
}

const openAuth = vi.fn((_mode?: string) => {})

const state = {
  channels: [] as Array<{ topic: string, opts: Record<string, unknown> }>,
  bindings: [] as Array<{ type: string, event: string, cb: (payload: Payload) => void }>,
  subscribeCb: null as ((status: string) => void) | null,
  sent: [] as Array<Record<string, unknown>>,
  tracked: [] as Array<Record<string, unknown>>,
  presence: {} as Record<string, unknown>,
  removals: 0
}

/**
 * The app's own plugins (bots, agent deployments, …) boot in this environment,
 * see the mocked signed-in `useAuth`, and open THEIR channels through the SAME
 * mocked client. Everything below is therefore scoped to this room's topic.
 */
const isOurChannel = (topic: string) => topic.startsWith('profile-room:')

function reset() {
  authState.userId.value = 'viewer-1'
  authState.isAuthenticated.value = true
  authState.profile.value = {
    display_name: 'Ada', username: 'ada', avatar_url: 'https://cdn.test/a.png'
  }
  state.channels = []
  state.bindings = []
  state.subscribeCb = null
  state.sent = []
  state.tracked = []
  state.presence = {}
  state.removals = 0
}

const ourChannels = new WeakSet<object>()

function makeChannel(mine: boolean) {
  const ch: Record<string, unknown> = {
    on: (type: string, filter: { event: string }, cb: (payload: Payload) => void) => {
      if (mine) state.bindings.push({ type, event: filter.event, cb })
      return ch
    },
    subscribe: (cb?: (status: string) => void) => {
      if (mine && cb) state.subscribeCb = cb
      return ch
    },
    send: async (message: Record<string, unknown>) => {
      if (mine) state.sent.push(message)
      return 'ok'
    },
    track: async (payload: Record<string, unknown>) => {
      if (mine) state.tracked.push(payload)
      return 'ok'
    },
    untrack: async () => 'ok',
    presenceState: () => mine ? state.presence : {},
    unsubscribe: async () => 'ok'
  }
  if (mine) ourChannels.add(ch)
  return ch
}

/** Chainable no-op: the app's plugins read tables this file does not model. */
function stubChain() {
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    order: () => links,
    limit: () => links,
    maybeSingle: async () => ({ data: null, error: null }),
    single: async () => ({ data: null, error: null }),
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: [], error: null }).then(...args)
  }
  return links
}

const client = {
  from: () => ({ select: () => stubChain(), insert: () => stubChain(), delete: () => stubChain() }),
  rpc: async () => ({ data: null, error: null }),
  channel: (topic: string, opts?: Record<string, unknown>) => {
    const mine = isOurChannel(topic)
    if (mine) state.channels.push({ topic, opts: opts ?? {} })
    return makeChannel(mine)
  },
  removeChannel: (channel: unknown) => {
    if (ourChannels.has(channel as object)) state.removals++
    return Promise.resolve('ok')
  }
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authState)
// The full modal shape: app plugins (useAiProviderPrompt) watch `open`, and a
// bare { openAuth } stub crashed their watcher as an unhandled rejection.
mockNuxtImport('useAuthModal', () => () => ({
  open: ref(false),
  step: ref('email'),
  presetEmail: ref(''),
  wallMode: ref(false),
  openAuth,
  closeAuth: () => {},
  setWallMode: () => {}
}))

function handler(type: string, event: string) {
  const found = state.bindings.find((b) => b.type === type && b.event === event)
  if (!found) throw new Error(`no ${type}/${event} handler`)
  return found.cb
}

/**
 * Instances live for the whole module (nothing unmounts them), and they watch the
 * SHARED auth refs. A room left open re-tracks presence the moment the next test's
 * setup touches the profile — landing a track() nobody in that test asked for.
 * Nulling the profile id is the composable's own teardown, so retire every room.
 */
const rooms: Array<Ref<string | null>> = []
function target(id: string | null): Ref<string | null> {
  const r = ref<string | null>(id)
  rooms.push(r)
  return r
}

describe('useProfileLiveRoom', () => {
  beforeEach(() => {
    reset()
    openAuth.mockClear()
    vi.useFakeTimers()
  })

  afterEach(async () => {
    for (const r of rooms) r.value = null
    rooms.length = 0
    await nextTick()
    vi.useRealTimers()
  })

  it('opens one room per profile with self-echo off and the viewer as presence key', () => {
    useProfileLiveRoom(target('p1'))
    expect(state.channels).toHaveLength(1)
    expect(state.channels[0]!.topic).toBe('profile-room:p1')
    expect(state.channels[0]!.opts).toEqual({
      config: {
        broadcast: { self: false, ack: false },
        presence: { key: 'viewer-1' }
      }
    })
    expect(state.bindings.map((b) => `${b.type}:${b.event}`)).toEqual([
      'broadcast:reaction', 'broadcast:sticker', 'broadcast:cursor',
      'presence:sync', 'presence:join', 'presence:leave'
    ])
  })

  it('an anon visitor joins under a generated key and never tracks presence', () => {
    authState.userId.value = null
    authState.isAuthenticated.value = false
    const room = useProfileLiveRoom(target('p1'))

    const config = state.channels[0]!.opts.config as { presence: { key: string } }
    const presence = config.presence
    expect(presence.key).toMatch(/^anon-\d+$/)

    state.subscribeCb!('SUBSCRIBED')
    expect(room.connected.value).toBe(true)
    expect(state.tracked).toEqual([])
  })

  it('tracks the signed-in visitor on subscribe and re-tracks when the profile changes', async () => {
    const room = useProfileLiveRoom(target('p1'))
    state.subscribeCb!('SUBSCRIBED')

    expect(room.connected.value).toBe(true)
    expect(state.tracked[0]).toMatchObject({
      userId: 'viewer-1', name: 'Ada', avatar: 'https://cdn.test/a.png'
    })
    expect(typeof state.tracked[0]!.color).toBe('string')

    authState.profile.value = { display_name: 'Ada L.', username: 'ada', avatar_url: null }
    await nextTick()
    expect(state.tracked[1]).toMatchObject({ name: 'Ada L.', avatar: null })

    state.subscribeCb!('CLOSED')
    expect(room.connected.value).toBe(false)
  })

  it('falls back through display_name → username → Visitor for the tracked name', () => {
    authState.profile.value = { display_name: '', username: 'ada', avatar_url: null }
    useProfileLiveRoom(target('p1'))
    state.subscribeCb!('SUBSCRIBED')
    expect(state.tracked[0]).toMatchObject({ name: 'ada' })
  })

  it('presence sync builds the roster from both entry shapes', () => {
    const room = useProfileLiveRoom(target('p1'))
    state.presence = {
      'u1': [{ userId: 'u1', name: 'One', avatar: null, color: '#fff' }],
      'u2': { userId: 'u2' },
      'ghost': [{ name: 'no id' }]
    }
    handler('presence', 'sync')({})

    expect(room.presenceUsers.value.map((u) => u.userId)).toEqual(['u1', 'u2'])
    // A missing name/colour is filled in rather than rendering blank.
    expect(room.presenceUsers.value[1]!.name).toBe('Visitor')
    expect(room.presenceUsers.value[1]!.color).toMatch(/^#[0-9a-f]{6}$/)
    expect(room.viewerCount.value).toBe(2)
  })

  it('join seeds a centred cursor and leave removes it', () => {
    const room = useProfileLiveRoom(target('p1'))
    state.presence = { 'u1': [{ userId: 'u1', name: 'One' }] }

    handler('presence', 'join')({ newPresences: [{ userId: 'u1', name: 'One' }, { name: 'no id' }] })
    expect(room.remoteCursors.value).toHaveLength(1)
    expect(room.remoteCursors.value[0]).toMatchObject({ userId: 'u1', name: 'One', x: 0.5, y: 0.5 })

    state.presence = {}
    handler('presence', 'leave')({ leftPresences: [{ userId: 'u1' }, {}] })
    expect(room.remoteCursors.value).toEqual([])
    expect(room.presenceUsers.value).toEqual([])
  })

  it('a remote cursor is clamped, remembered, and the viewer never renders its own', () => {
    const room = useProfileLiveRoom(target('p1'))
    const cursor = handler('broadcast', 'cursor')

    cursor({ payload: { userId: 'u1', name: 'One', x: 4, y: -2 } })
    expect(room.remoteCursors.value[0]).toMatchObject({ userId: 'u1', x: 1, y: 0 })

    // A follow-up frame without identity keeps what it already knew.
    cursor({ payload: { userId: 'u1', x: 0.25, y: 0.75 } })
    expect(room.remoteCursors.value).toHaveLength(1)
    expect(room.remoteCursors.value[0]).toMatchObject({ name: 'One', x: 0.25, y: 0.75 })

    // A self-echo (another tab of the same account) is dropped, and so is an
    // anonymous frame with no userId.
    cursor({ payload: { userId: 'viewer-1', x: 0.1, y: 0.1 } })
    cursor({ payload: { x: 0.1, y: 0.1 } })
    expect(room.remoteCursors.value).toHaveLength(1)
  })

  it('stale cursors are swept after the idle window', () => {
    const room = useProfileLiveRoom(target('p1'))
    handler('broadcast', 'cursor')({ payload: { userId: 'u1', x: 0.5, y: 0.5 } })
    expect(room.remoteCursors.value).toHaveLength(1)

    vi.advanceTimersByTime(4000)
    expect(room.remoteCursors.value).toHaveLength(1)

    vi.advanceTimersByTime(6000)
    expect(room.remoteCursors.value).toEqual([])
  })

  it('sending a reaction broadcasts once and shows it locally exactly once', () => {
    const room = useProfileLiveRoom(target('p1'))

    room.sendReaction('🔥', 0.2, 0.3)
    expect(state.sent).toEqual([
      { type: 'broadcast', event: 'reaction', payload: { emoji: '🔥', x: 0.2, y: 0.3 } }
    ])
    // self: false means the socket will not echo it back — the local push is the
    // ONLY copy the sender ever gets.
    expect(room.floatingEvents.value).toHaveLength(1)
    expect(room.floatingEvents.value[0]).toMatchObject({ kind: 'reaction', emoji: '🔥', x: 0.2, y: 0.3 })

    // Out-of-range coordinates are clamped before they travel.
    room.sendReaction('✨', 9, -9)
    expect(state.sent[1]!.payload).toEqual({ emoji: '✨', x: 1, y: 0 })
  })

  it('sending a sticker broadcasts under its own event with the id as `id`', () => {
    const room = useProfileLiveRoom(target('p1'))
    room.sendSticker('rocket', 0.4, 0.6)
    expect(state.sent[0]).toEqual({
      type: 'broadcast', event: 'sticker', payload: { id: 'rocket', x: 0.4, y: 0.6 }
    })
    expect(room.floatingEvents.value[0]).toMatchObject({ kind: 'sticker', stickerId: 'rocket' })
  })

  it('incoming reactions and stickers float; malformed payloads are ignored', () => {
    const room = useProfileLiveRoom(target('p1'))

    handler('broadcast', 'reaction')({ payload: { emoji: '👏', x: 0.1, y: 0.2 } })
    handler('broadcast', 'sticker')({ payload: { id: 'star', x: 0.3, y: 0.4 } })
    expect(room.floatingEvents.value.map((e) => e.kind)).toEqual(['reaction', 'sticker'])

    handler('broadcast', 'reaction')({ payload: {} })
    handler('broadcast', 'sticker')({ payload: {} })
    expect(room.floatingEvents.value).toHaveLength(2)

    // Every floating event carries a distinct id so the exit animation can key on it.
    expect(new Set(room.floatingEvents.value.map((e) => e.id)).size).toBe(2)
  })

  it('a signed-out visitor is prompted instead of broadcasting', () => {
    authState.userId.value = null
    authState.isAuthenticated.value = false
    const room = useProfileLiveRoom(target('p1'))

    expect(room.requireAuth()).toBe(false)
    room.sendReaction('🔥')
    room.sendSticker('rocket')
    room.broadcastCursor(0.5, 0.5)
    vi.advanceTimersByTime(100)

    expect(state.sent).toEqual([])
    expect(room.floatingEvents.value).toEqual([])
    expect(openAuth).toHaveBeenCalledWith('email')
  })

  it('does not prompt while the session exists but the claims have not landed', () => {
    // userId lags isAuthenticated for a beat after sign-in; prompting there
    // would throw the auth modal at someone who is already signed in.
    authState.userId.value = null
    authState.isAuthenticated.value = true
    const room = useProfileLiveRoom(target('p1'))

    expect(room.requireAuth()).toBe(false)
    room.sendReaction('🔥')
    expect(openAuth).not.toHaveBeenCalled()
    expect(state.sent).toEqual([])
  })

  it('cursor broadcasts are throttled to one frame carrying the last position', () => {
    const room = useProfileLiveRoom(target('p1'))

    room.broadcastCursor(0.1, 0.1)
    room.broadcastCursor(0.2, 0.2)
    room.broadcastCursor(2, -2)
    expect(state.sent).toEqual([])

    vi.advanceTimersByTime(40)
    expect(state.sent).toHaveLength(1)
    expect(state.sent[0]).toMatchObject({ type: 'broadcast', event: 'cursor' })
    expect(state.sent[0]!.payload).toMatchObject({ userId: 'viewer-1', name: 'Ada', x: 1, y: 0 })

    // The window reopens for the next move.
    room.broadcastCursor(0.5, 0.5)
    vi.advanceTimersByTime(40)
    expect(state.sent).toHaveLength(2)

    // A window that closes with nothing pending sends nothing.
    vi.advanceTimersByTime(200)
    expect(state.sent).toHaveLength(2)
  })

  it('switching profiles tears the old room down and clears its state', async () => {
    const viewed = target('p1')
    const room = useProfileLiveRoom(viewed)
    state.subscribeCb!('SUBSCRIBED')
    handler('broadcast', 'cursor')({ payload: { userId: 'u1', x: 0.5, y: 0.5 } })
    state.presence = { 'u1': [{ userId: 'u1' }] }
    handler('presence', 'sync')({})
    expect(room.presenceUsers.value).toHaveLength(1)

    viewed.value = 'p2'
    await nextTick()
    expect(state.removals).toBe(1)
    expect(state.channels[1]!.topic).toBe('profile-room:p2')
    expect(room.presenceUsers.value).toEqual([])
    expect(room.remoteCursors.value).toEqual([])
    expect(room.connected.value).toBe(false)

    viewed.value = null
    await nextTick()
    expect(state.removals).toBe(2)
    expect(state.channels).toHaveLength(2)

    // With no channel there is nothing to send into.
    room.sendReaction('🔥')
    expect(state.sent).toEqual([])
  })

  it('stopping clears a pending cursor frame and the sweep timer', async () => {
    const viewed = target('p1')
    const room = useProfileLiveRoom(viewed)
    room.broadcastCursor(0.5, 0.5)

    viewed.value = null
    await nextTick()
    vi.advanceTimersByTime(5000)
    expect(state.sent).toEqual([])
  })
})
