// @vitest-environment nuxt
//
// A listing, live: the view counter, the presence roster, and the room.
//
// Three signals that are deliberately different in kind, and the tests here are
// mostly about keeping them different:
//
//   * the PERSISTED count is deduped by a device-local token that must be minted
//     once and reused — and a signed-in viewer must not send one at all;
//   * PRESENCE is signed-in only. An anonymous "someone is here" with no name is
//     presence theatre and would let a listing fake a crowd, so `track` must never
//     run for a signed-out visitor;
//   * the ROOM is broadcast, not stored, with `self: false` — the sender shows its
//     own message locally, so an echo would double every message and every emoji.
//
// Everything arriving over the wire is treated as hostile: a "reaction" carrying a
// paragraph, a message with no author, an x-coordinate off the surface. And because
// `assetId` is a getter, switching listings has to release the old channel — a panel
// that leaked one channel per listing viewed would leak them all session long.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, ref, nextTick } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { useAssetSocial, ROOM_MESSAGE_MAX, type AssetViewer } from '~/composables/marketplace/useAssetSocial'

const VIEWER_KEY_STORAGE = 'nexow-viewer-key'

type ChannelArg = { new?: unknown; payload?: unknown }

/** The most recently joined channel, flattened for assertions. */
const room = {
  name: '',
  config: null as unknown,
  handlers: new Map<string, (arg: ChannelArg) => void>(),
  subscribeCb: null as ((status: string) => void) | null,
  sent: [] as { type: string; event: string; payload: unknown }[],
  tracked: [] as unknown[],
  presence: {} as Record<string, AssetViewer[]>,
  removed: 0
}

// Other app-wide composables subscribe on this same client when the signed-in id
// changes, so the bookkeeping is scoped to this listing's channel — otherwise their
// channels and teardowns land in these assertions.
const ASSET = 'asset:'

function makeChannel(name: string, config: unknown) {
  const mine = name.startsWith(ASSET)
  if (mine) {
    room.name = name
    room.config = config
    room.handlers = new Map()
    room.subscribeCb = null
    room.sent = []
    room.tracked = []
  }
  const channel = {
    name,
    on(type: string, filter: { event?: string }, handler: (arg: ChannelArg) => void) {
      if (mine) room.handlers.set(`${type}:${filter.event ?? ''}`, handler)
      return channel
    },
    subscribe(callback: (status: string) => void) {
      if (mine) room.subscribeCb = callback
      return channel
    },
    send: async (message: { type: string; event: string; payload: unknown }) => {
      if (mine) room.sent.push(message)
      return 'ok'
    },
    track: async (payload: unknown) => {
      if (mine) room.tracked.push(payload)
      return 'ok'
    },
    presenceState: () => room.presence
  }
  return channel
}

const state = {
  row: { view_count: 7, install_count: 3 } as { view_count: number | null; install_count: number | null } | null,
  recordedView: 8 as unknown,
  rpcThrows: false
}

const client = {
  from: vi.fn((_table: string) => {
    // Fluent builder: Nuxt plugins (widget-build-jobs, etc.) share this client and
    // chain `.eq().in()` — a narrow mock that only exposes maybeSingle throws
    // unhandled rejections into the suite.
    const api: Record<string, unknown> = {}
    const self = () => api
    api.select = self
    api.eq = self
    api.in = self
    api.order = self
    api.limit = self
    api.maybeSingle = async () => ({ data: state.row, error: null })
    api.then = (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: [], error: null }).then(...args)
    return api
  }),
  // Parameters declared so `rpc.mock.calls[0][1]` is indexable.
  rpc: vi.fn(async (_fn: string, _args?: Record<string, unknown>) => {
    if (state.rpcThrows) throw new Error('rpc down')
    return { data: state.recordedView }
  }),
  channel: vi.fn((name: string, config?: unknown) => makeChannel(name, config)),
  removeChannel: vi.fn(async (channel: { name?: string }) => {
    if (String(channel?.name ?? '').startsWith(ASSET)) room.removed++
  }),
  // The app's auth plugin reads this on boot; a client without it throws into an
  // unrelated watcher and buries the real output.
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
  }
}

const auth = {
  userId: ref<string | null>('me'),
  isAuthenticated: ref(true),
  profile: ref<{ username: string | null; avatar_url: string | null } | null>({
    username: 'alice',
    avatar_url: 'https://img/alice.png'
  })
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => auth)

const assetId = ref<string | null>('asset-1')

let api: ReturnType<typeof useAssetSocial>
const Harness = defineComponent({
  setup() {
    api = useAssetSocial(() => assetId.value)
    return () => null
  }
})

/** Let the immediate watcher's un-awaited loads settle. */
async function flush() {
  await nextTick()
  await Promise.resolve()
  await nextTick()
}

// Wrappers must be torn down between tests: every live harness keeps watching
// `assetId`, so a leaked one re-joins on every switch and doubles the channel
// bookkeeping these tests assert on.
let wrapper: VueWrapper | null = null
async function open() {
  wrapper?.unmount()
  wrapper = await mountSuspended(Harness)
  await flush()
}

function fire(key: string, arg: ChannelArg) {
  room.handlers.get(key)!(arg)
}

/** The arguments of the most recent record_asset_view call. */
function viewArgs(): Record<string, unknown> {
  const calls = client.rpc.mock.calls.filter((call) => call[0] === 'record_asset_view')
  return calls.at(-1)![1] as Record<string, unknown>
}

describe('useAssetSocial', () => {
  beforeEach(() => {
    localStorage.removeItem(VIEWER_KEY_STORAGE)
    assetId.value = 'asset-1'
    auth.userId.value = 'me'
    auth.profile.value = { username: 'alice', avatar_url: 'https://img/alice.png' }
    state.row = { view_count: 7, install_count: 3 }
    state.recordedView = 8
    state.rpcThrows = false
    room.presence = {}
    room.removed = 0
    client.rpc.mockClear()
    client.channel.mockClear()
    client.removeChannel.mockClear()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    vi.useRealTimers()
  })

  it('seeds the counters off the row before any event lands', async () => {
    await open()
    expect(api.viewCount.value).toBe(8) // record_asset_view answers with the new total
    expect(api.installCount.value).toBe(3)
  })

  it('keeps the counters at zero when the row cannot be read', async () => {
    state.row = null
    state.recordedView = null
    await open()
    expect(api.viewCount.value).toBe(0)
    expect(api.installCount.value).toBe(0)
  })

  it('a signed-in viewer is deduped by their account, not a device token', async () => {
    await open()
    expect(viewArgs()).toEqual({ p_asset_id: 'asset-1', p_viewer_key: null })
  })

  it('an anonymous reader gets one device token, minted once and reused', async () => {
    auth.userId.value = null
    await open()

    const token = localStorage.getItem(VIEWER_KEY_STORAGE)
    expect(token).toBeTruthy()
    expect(viewArgs().p_viewer_key).toBe(token)

    assetId.value = 'asset-2'
    await flush()
    expect(viewArgs().p_viewer_key).toBe(token)
    expect(localStorage.getItem(VIEWER_KEY_STORAGE)).toBe(token)
  })

  // A view that fails to record is not worth surfacing — the listing still works.
  it('survives a view that cannot be recorded', async () => {
    state.rpcThrows = true
    await open()
    expect(api.viewCount.value).toBe(7)
  })

  it('joins the listing’s channel and never echoes its own broadcasts', async () => {
    await open()
    expect(room.name).toBe('asset:asset-1')
    expect(room.config).toMatchObject({
      config: {
        presence: { key: 'me' },
        broadcast: { self: false, ack: false }
      }
    })
  })

  it('an anonymous visitor joins under their device token, not as a person', async () => {
    auth.userId.value = null
    await open()
    const key = (room.config as { config: { presence: { key: string } } }).config.presence.key
    expect(key).toMatch(/^anon-/)
  })

  // Subscribing to the ROW is what makes an install elsewhere show up here at once.
  it('mirrors the row’s counters live, ignoring anything that is not a number', async () => {
    await open()

    fire('postgres_changes:UPDATE', { new: { view_count: 42, install_count: 9 } })
    expect(api.viewCount.value).toBe(42)
    expect(api.installCount.value).toBe(9)

    fire('postgres_changes:UPDATE', { new: { view_count: 'lots' } })
    expect(api.viewCount.value).toBe(42)
    expect(api.installCount.value).toBe(9)
  })

  it('only signed-in visitors join the roster, and only once subscribed', async () => {
    await open()

    room.subscribeCb!('CHANNEL_ERROR')
    expect(room.tracked).toEqual([])

    room.subscribeCb!('SUBSCRIBED')
    expect(room.tracked).toEqual([{ userId: 'me', username: 'alice', avatar: 'https://img/alice.png' }])
  })

  it('an anonymous visitor is never tracked as presence', async () => {
    auth.userId.value = null
    await open()

    room.subscribeCb!('SUBSCRIBED')
    expect(room.tracked).toEqual([])
  })

  it('presence sync dedupes a viewer’s tabs and counts everyone but you', async () => {
    await open()

    room.presence = {
      me: [{ userId: 'me', username: 'alice', avatar: null }],
      bob: [
        { userId: 'bob', username: 'bob', avatar: null },
        { userId: 'bob', username: 'bob', avatar: null }
      ],
      ghost: [{ userId: '', username: null, avatar: null }]
    }
    fire('presence:sync', {})

    expect(api.viewers.value.map((v) => v.userId)).toEqual(['me', 'bob'])
    expect(api.otherViewers.value.map((v) => v.userId)).toEqual(['bob'])
  })

  describe('the room', () => {
    it('shows your message locally and broadcasts it exactly once', async () => {
      await open()

      expect(api.say('does this do 4h?')).toBe(true)
      expect(api.messages.value).toHaveLength(1)
      expect(api.messages.value[0]).toMatchObject({
        userId: 'me',
        username: 'alice',
        avatar: 'https://img/alice.png',
        body: 'does this do 4h?'
      })
      expect(room.sent).toHaveLength(1)
      expect(room.sent[0]).toMatchObject({ type: 'broadcast', event: 'say' })
    })

    it('refuses an anonymous voice, and an empty one', async () => {
      await open()

      expect(api.say('   ')).toBe(false)
      auth.userId.value = null
      expect(api.say('hello')).toBe(false)
      expect(api.messages.value).toEqual([])
      expect(room.sent).toEqual([])
    })

    it('caps what one person can say in a room nobody can scroll back through', async () => {
      await open()

      api.say('x'.repeat(ROOM_MESSAGE_MAX + 200))
      expect(api.messages.value[0]!.body).toHaveLength(ROOM_MESSAGE_MAX)
    })

    it('accepts an inbound message and rejects an unattributable one', async () => {
      await open()

      fire('broadcast:say', { payload: { id: 'm1', userId: 'bob', username: 'bob', avatar: null, body: 'hi', at: 5 } })
      expect(api.messages.value).toHaveLength(1)
      expect(api.messages.value[0]).toMatchObject({ id: 'm1', userId: 'bob', body: 'hi', at: 5 })

      fire('broadcast:say', { payload: { id: 'm2', body: 'no author' } })
      fire('broadcast:say', { payload: { id: 'm3', userId: 'bob', body: 42 } })
      fire('broadcast:say', { payload: { id: 'm4', userId: 'bob', body: '    ' } })
      fire('broadcast:say', { payload: null })
      expect(api.messages.value).toHaveLength(1)
    })

    it('fills in what a sloppy sender left out, and caps its body too', async () => {
      await open()

      fire('broadcast:say', {
        payload: { userId: 'bob', body: 'y'.repeat(ROOM_MESSAGE_MAX + 10), username: 7, avatar: 7 }
      })
      const message = api.messages.value[0]!
      expect(message.body).toHaveLength(ROOM_MESSAGE_MAX)
      expect(message.username).toBeNull()
      expect(message.avatar).toBeNull()
      expect(message.id).toContain('bob-')
      expect(message.at).toBeGreaterThan(0)
    })

    it('never shows the same message twice, and keeps only the recent backlog', async () => {
      await open()

      fire('broadcast:say', { payload: { id: 'dupe', userId: 'bob', body: 'once' } })
      fire('broadcast:say', { payload: { id: 'dupe', userId: 'bob', body: 'once' } })
      expect(api.messages.value).toHaveLength(1)

      for (let i = 0; i < 45; i++) {
        fire('broadcast:say', { payload: { id: `m${i}`, userId: 'bob', body: `n${i}` } })
      }
      expect(api.messages.value).toHaveLength(40)
      expect(api.messages.value.at(-1)!.body).toBe('n44')
    })
  })

  describe('reactions', () => {
    it('anyone may throw one — there is nothing to attribute', async () => {
      auth.userId.value = null
      await open()

      api.react('🔥', 0.25)
      expect(api.floating.value).toHaveLength(1)
      expect(api.floating.value[0]).toMatchObject({ emoji: '🔥', x: 0.25 })
      expect(room.sent[0]).toMatchObject({ type: 'broadcast', event: 'react', payload: { emoji: '🔥', x: 0.25 } })
    })

    it('refuses a "reaction" carrying a paragraph', async () => {
      await open()

      fire('broadcast:react', { payload: { emoji: 'this is not an emoji at all', x: 0.5 } })
      fire('broadcast:react', { payload: { emoji: 42 } })
      fire('broadcast:react', { payload: null })
      expect(api.floating.value).toEqual([])
    })

    it('keeps an inbound reaction on the surface it was thrown at', async () => {
      await open()

      fire('broadcast:react', { payload: { emoji: '🚀', x: 4 } })
      fire('broadcast:react', { payload: { emoji: '🚀', x: -2 } })
      fire('broadcast:react', { payload: { emoji: '🚀' } })
      expect(api.floating.value.map((r) => r.x).slice(0, 2)).toEqual([1, 0])
      expect(api.floating.value[2]!.x).toBeGreaterThanOrEqual(0)
      expect(api.floating.value[2]!.x).toBeLessThanOrEqual(1)
    })

    it('holds only a burst on screen, and drops each one after its animation', async () => {
      await open()

      for (let i = 0; i < 20; i++) api.react('✨', 0.5)
      expect(api.floating.value).toHaveLength(15)

      vi.useFakeTimers()
      api.react('💧', 0.5)
      await vi.advanceTimersByTimeAsync(2700)
      expect(api.floating.value.some((r) => r.emoji === '💧')).toBe(false)
    })
  })

  describe('switching listings', () => {
    it('releases the old channel and joins the new one', async () => {
      await open()
      api.say('hello')
      expect(api.messages.value).toHaveLength(1)

      assetId.value = 'asset-2'
      await flush()

      expect(room.removed).toBe(1)
      expect(room.name).toBe('asset:asset-2')
      expect(api.messages.value).toEqual([])
      expect(api.viewers.value).toEqual([])
      expect(api.floating.value).toEqual([])
    })

    it('an empty id closes the room without counting a view', async () => {
      await open()
      const views = () => client.rpc.mock.calls.filter((call) => call[0] === 'record_asset_view').length
      const before = views()

      assetId.value = null
      await flush()

      expect(room.removed).toBe(1)
      expect(views()).toBe(before)
      expect(api.say('anyone?')).toBe(false)
    })

    it('leaves the room when the surface goes away', async () => {
      await open()
      wrapper!.unmount()
      expect(room.removed).toBe(1)
    })
  })

  // The listing page mounts the provenance row (counts) and the live room (presence
  // + chat) at once, and both watch the same asset id. Two independent
  // `channel('asset:<id>')` calls racing to `.on(...)` the same topic is what used to
  // throw "cannot add postgres_changes callbacks ... after subscribe()" and take the
  // whole page down with it — see the module doc.
  describe('two consumers watching the same asset', () => {
    let wrapperA: VueWrapper | null = null
    let wrapperB: VueWrapper | null = null

    afterEach(() => {
      wrapperA?.unmount()
      wrapperB?.unmount()
      wrapperA = null
      wrapperB = null
    })

    it('shares one real channel, and only tears it down once both are gone', async () => {
      let apiA: ReturnType<typeof useAssetSocial> | undefined
      let apiB: ReturnType<typeof useAssetSocial> | undefined
      const HarnessA = defineComponent({
        setup() {
          apiA = useAssetSocial(() => assetId.value)
          return () => null
        }
      })
      const HarnessB = defineComponent({
        setup() {
          apiB = useAssetSocial(() => assetId.value)
          return () => null
        }
      })

      wrapperA = await mountSuspended(HarnessA)
      await flush()
      const joinsAfterFirst = client.channel.mock.calls.filter((c) => String(c[0]).startsWith(ASSET)).length
      wrapperB = await mountSuspended(HarnessB)
      await flush()

      // The second consumer must not open a second subscription to the same topic.
      expect(client.channel.mock.calls.filter((c) => String(c[0]).startsWith(ASSET)).length).toBe(joinsAfterFirst)
      expect(joinsAfterFirst).toBe(1)

      fire('postgres_changes:UPDATE', { new: { view_count: 11, install_count: 4 } })
      expect(apiA!.viewCount.value).toBe(11)
      expect(apiB!.viewCount.value).toBe(11)

      wrapperA.unmount()
      wrapperA = null
      expect(room.removed).toBe(0) // B is still watching — the channel stays up

      wrapperB!.unmount()
      wrapperB = null
      expect(room.removed).toBe(1) // last one out tears it down
    })
  })
})
