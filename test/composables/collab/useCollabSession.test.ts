// useCollabSession: the socket half of a live screen.
//
// The invariant this file exists for is the ASYMMETRY between presence and
// cursors. Off-screen screens stay MOUNTED in this app, so if losing visibility
// didn't stop the cursor wire, every screen in every workspace would stream
// pointers at each other — that is the whole cost model of the feature. But
// presence must NOT stop, or your avatar would vanish from the tab the moment
// you looked at another workspace, which is exactly when a collaborator wants to
// know you're still around.
//
// Around that sit the rules that keep the room honest: the channel is PRIVATE
// (a public topic would let anyone with the anon key harvest the roster), a
// cursor frame carries only a position because identity comes from presence, the
// sender never renders its own pointer, and stale pointers are swept.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { __resetCollabSessions, useCollabSession } from '~/composables/collab/useCollabSession'
import { hashColor } from '~/utils/liveCursor'

type Payload = Record<string, unknown>

const authState = {
  userId: ref<string | null>('me'),
  isAuthenticated: ref(true),
  profile: ref<Record<string, unknown> | null>({
    display_name: 'Ada',
    username: 'ada',
    avatar_url: 'https://cdn.test/a.png'
  })
}

const state = {
  channels: [] as Array<{ topic: string; opts: Record<string, unknown> }>,
  bindings: [] as Array<{ type: string; event: string; cb: (p: Payload) => void }>,
  subscribeCb: null as ((status: string) => void) | null,
  sent: [] as Array<Record<string, unknown>>,
  tracked: [] as Array<Record<string, unknown>>,
  presence: {} as Record<string, unknown>,
  removals: 0
}

// The app's own plugins boot in this environment and open THEIR channels through
// the same mocked client, so everything is scoped to our topic prefix.
const isOurChannel = (topic: string) => topic.startsWith('screen-collab:')
const ourChannels = new WeakSet<object>()

function makeChannel(mine: boolean) {
  const ch: Record<string, unknown> = {
    state: 'joined',
    on: (type: string, filter: { event: string }, cb: (p: Payload) => void) => {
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
    presenceState: () => (mine ? state.presence : {}),
    unsubscribe: async () => 'ok'
  }
  if (mine) ourChannels.add(ch)
  return ch
}

function stubChain() {
  const links: Record<string, unknown> = {
    eq: () => links,
    neq: () => links,
    in: () => links,
    order: () => links,
    limit: () => links,
    maybeSingle: async () => ({ data: null, error: null }),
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

/** Fire a bound handler for one of our channel's events. */
function fire(type: string, event: string, payload: Payload) {
  const binding = state.bindings.find((b) => b.type === type && b.event === event)
  if (!binding) throw new Error(`no ${type}/${event} binding`)
  binding.cb(payload)
}

/** Put people on the roster the way a presence sync would. */
function setRoster(...people: Array<Record<string, unknown>>) {
  state.presence = Object.fromEntries(people.map((p) => [p.id as string, [p]]))
  fire('presence', 'sync', {})
}

const scopes: ReturnType<typeof effectScope>[] = []

/** Build the composable inside a scope we can dispose, since it registers
 *  onScopeDispose and otherwise leaks its channel into the next test. */
function mount(sessionId: string, options: Parameters<typeof useCollabSession>[1] = {}) {
  const scope = effectScope()
  scopes.push(scope)
  return scope.run(() => useCollabSession(sessionId, options))!
}

describe('useCollabSession', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    authState.userId.value = 'me'
    state.channels = []
    state.bindings = []
    state.subscribeCb = null
    state.sent = []
    state.tracked = []
    state.presence = {}
    state.removals = 0
    __resetCollabSessions()
  })

  afterEach(() => {
    while (scopes.length) scopes.pop()!.stop()
    vi.useRealTimers()
  })

  it('opens ONE private channel on a stable topic', () => {
    mount('sess-1')
    expect(state.channels).toHaveLength(1)
    const { topic, opts } = state.channels[0]!
    // Stable, because every participant has to land in the same room — this is
    // why the app's liveChannel helper (which appends a per-subscribe seq) is
    // unusable here.
    expect(topic).toBe('screen-collab:sess-1')
    const config = (opts as { config?: Record<string, unknown> }).config ?? {}
    // Private, because a public broadcast topic has no access control and this
    // one carries names, avatars and live pointer positions.
    expect(config.private).toBe(true)
    // self:false, because the sender already knows where its own pointer is.
    expect((config.broadcast as { self?: boolean })?.self).toBe(false)
  })

  it('shares one channel between consumers of the same session', () => {
    // The tab strip and the canvas both want this session; a second
    // .channel(sameTopic) racing .on() would throw.
    mount('sess-1')
    mount('sess-1')
    expect(state.channels).toHaveLength(1)
  })

  it('tracks presence once subscribed, and publishes who you are', () => {
    mount('sess-1')
    state.subscribeCb?.('SUBSCRIBED')
    expect(state.tracked).toHaveLength(1)
    expect(state.tracked[0]).toMatchObject({ id: 'me', name: 'Ada', here: true })
  })

  it('builds the roster from presence, owner first', () => {
    const room = mount('sess-1')
    state.subscribeCb?.('SUBSCRIBED')
    setRoster(
      { id: 'z', name: 'Zoe', role: 'editor' },
      { id: 'a', name: 'Ada', role: 'owner' }
    )
    expect(room.people.value.map((p) => p.id)).toEqual(['a', 'z'])
    expect(room.roster.value[0]!.state).toBe('viewing')
  })

  it('throttles cursors to one frame carrying the LAST position', () => {
    const room = mount('sess-1')
    state.subscribeCb?.('SUBSCRIBED')

    room.sendCursor(0.1, 0.1)
    room.sendCursor(0.2, 0.2)
    room.sendCursor(0.9, 0.8)
    expect(state.sent).toHaveLength(0)

    vi.advanceTimersByTime(40)
    expect(state.sent).toHaveLength(1)
    // The last position is the one still true when the frame goes out.
    expect(state.sent[0]!.payload).toMatchObject({ u: 'me', x: 0.9, y: 0.8 })
    // Identity is NOT on the wire — it comes from presence, and it is ~90% of
    // the bytes it would otherwise cost 25 times a second.
    expect(state.sent[0]!.payload).not.toHaveProperty('name')
    expect(state.sent[0]!.payload).not.toHaveProperty('avatar')
  })

  it('clamps a cursor into the canvas fraction space', () => {
    const room = mount('sess-1')
    state.subscribeCb?.('SUBSCRIBED')
    room.sendCursor(4, -2)
    vi.advanceTimersByTime(40)
    expect(state.sent[0]!.payload).toMatchObject({ x: 1, y: 0 })
  })

  it('draws a peer cursor with their roster identity, and never its own', () => {
    const room = mount('sess-1')
    state.subscribeCb?.('SUBSCRIBED')
    setRoster(
      { id: 'me', name: 'Ada', role: 'owner' },
      { id: 'bea', name: 'Bea', role: 'editor', avatar: 'https://cdn.test/b.png' }
    )

    fire('broadcast', 'cur', { payload: { u: 'bea', x: 0.5, y: 0.25 } })
    fire('broadcast', 'cur', { payload: { u: 'me', x: 0.9, y: 0.9 } })

    expect(room.cursors.value).toHaveLength(1)
    expect(room.cursors.value[0]).toMatchObject({
      id: 'bea',
      name: 'Bea',
      avatar: 'https://cdn.test/b.png',
      color: hashColor('bea'),
      x: 0.5,
      y: 0.25
    })
  })

  it('ignores a pointer from someone not on the roster', () => {
    // Identity comes from presence, so a frame from an id nobody has vouched for
    // has nothing to draw and nothing to name.
    const room = mount('sess-1')
    state.subscribeCb?.('SUBSCRIBED')
    setRoster({ id: 'me', name: 'Ada', role: 'owner' })
    fire('broadcast', 'cur', { payload: { u: 'ghost', x: 0.5, y: 0.5 } })
    expect(room.cursors.value).toHaveLength(0)
  })

  it('marks a viewer\'s pointer so the room can see who cannot act', () => {
    const room = mount('sess-1')
    state.subscribeCb?.('SUBSCRIBED')
    setRoster({ id: 'cyd', name: 'Cyd', role: 'viewer' })
    fire('broadcast', 'cur', { payload: { u: 'cyd', x: 0.4, y: 0.4 } })
    expect(room.cursors.value[0]!.glyph).toBe('eye')
  })

  it('sweeps a pointer nobody has moved for a while', () => {
    const room = mount('sess-1')
    state.subscribeCb?.('SUBSCRIBED')
    setRoster({ id: 'bea', name: 'Bea', role: 'editor' })
    fire('broadcast', 'cur', { payload: { u: 'bea', x: 0.5, y: 0.5 } })
    expect(room.cursors.value).toHaveLength(1)

    // Someone reading a chart is still there — a pointer that stops for a few
    // seconds must not vanish.
    vi.advanceTimersByTime(6_000)
    expect(room.cursors.value).toHaveLength(1)

    // Past the idle window (checked on the sweep tick after it, since the sweep
    // runs on its own 2s cadence).
    vi.advanceTimersByTime(6_000)
    expect(room.cursors.value).toHaveLength(0)
  })

  it('drops a leaver\'s pointer immediately', () => {
    const room = mount('sess-1')
    state.subscribeCb?.('SUBSCRIBED')
    setRoster({ id: 'bea', name: 'Bea', role: 'editor' })
    fire('broadcast', 'cur', { payload: { u: 'bea', x: 0.5, y: 0.5 } })
    fire('presence', 'leave', { leftPresences: [{ id: 'bea' }] })
    expect(room.cursors.value).toHaveLength(0)
  })

  // THE ONE THAT MATTERS.
  it('stops the cursor wire when the screen is hidden but stays in the roster', async () => {
    const visible = ref(true)
    const room = mount('sess-1', { enabled: visible })
    state.subscribeCb?.('SUBSCRIBED')
    setRoster({ id: 'bea', name: 'Bea', role: 'editor' })
    fire('broadcast', 'cur', { payload: { u: 'bea', x: 0.5, y: 0.5 } })
    expect(room.cursors.value).toHaveLength(1)

    state.sent = []
    state.tracked = []
    visible.value = false
    await nextTick()

    // Presence keeps running — your avatar stays in the tab, dimmed.
    expect(state.tracked.at(-1)).toMatchObject({ id: 'me', here: false })
    // The wire goes quiet…
    room.sendCursor(0.3, 0.3)
    vi.advanceTimersByTime(100)
    expect(state.sent).toHaveLength(0)
    // …and the pointers you were shown are dropped, so coming back doesn't
    // reveal an eight-second-old ghost.
    expect(room.cursors.value).toHaveLength(0)
  })

  it('re-tracks when identity lands after the channel does', async () => {
    authState.profile.value = null
    mount('sess-1')
    state.subscribeCb?.('SUBSCRIBED')
    state.tracked = []

    // Profile hydration is a separate round trip; a roster full of "Someone" is
    // worse than a late one.
    authState.profile.value = { display_name: 'Ada', username: 'ada', avatar_url: null }
    await nextTick()
    expect(state.tracked.at(-1)).toMatchObject({ name: 'Ada' })
  })

  it('rejects an oversized broadcast payload instead of parsing it', () => {
    const room = mount('sess-1')
    state.subscribeCb?.('SUBSCRIBED')
    setRoster({ id: 'bea', name: 'Bea', role: 'editor' })
    fire('broadcast', 'cur', { payload: { u: 'bea', x: 0.5, y: 0.5, junk: 'x'.repeat(5000) } })
    expect(room.cursors.value).toHaveLength(0)
  })

  it('tears the channel down when the last consumer goes away', () => {
    const scopeA = effectScope()
    const scopeB = effectScope()
    scopeA.run(() => useCollabSession('sess-1'))
    scopeB.run(() => useCollabSession('sess-1'))
    expect(state.channels).toHaveLength(1)

    // One consumer leaving must not steal the channel from the other.
    scopeA.stop()
    expect(state.removals).toBe(0)
    scopeB.stop()
    expect(state.removals).toBe(1)
  })

  it('never opens a channel for a signed-out visitor', () => {
    authState.userId.value = null
    mount('sess-1')
    expect(state.channels).toHaveLength(0)
  })
})
