// @vitest-environment nuxt
//
// Counting post opens. The contract has three halves, and they pull against each
// other:
//
//   * WHO is looking. A signed-in viewer is deduped server-side by their profile
//     id and must not send a device token at all; a signed-out one is deduped only
//     by that token, which therefore has to be minted once and reused across every
//     post they open — a fresh key per post would count one person as many.
//   * HOW OFTEN we ask. The server is idempotent forever, so a post opened, closed
//     and reopened in one sitting is already counted; asking again is a round trip
//     that can only return the number we have. But a FAILED call must not be
//     remembered as done, or a network blip costs that view permanently.
//   * WHETHER we ask at all. No id, no client — no call.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import {
  useRecordPostView,
  __resetRecordedPostViews
} from '~/composables/community/useRecordPostView'

const VIEWER_KEY_STORAGE = 'nexow-viewer-key'

const state = {
  total: 12 as unknown,
  rpcThrows: false
}

// Nuxt plugins (agent deployments, widget build jobs, …) share this client the
// moment a Nuxt app exists, and they query and subscribe on it. Anything they touch
// that is missing here surfaces as an unhandled rejection from an unrelated file,
// so the surface is stubbed wide even though this composable only calls `rpc`.
const client = {
  rpc: vi.fn(async (_fn: string, _args?: Record<string, unknown>) => {
    if (state.rpcThrows) throw new Error('rpc down')
    return { data: state.total }
  }),
  from: vi.fn((_table: string) => {
    const api: Record<string, unknown> = {}
    const self = () => api
    api.select = self
    api.eq = self
    api.in = self
    api.order = self
    api.limit = self
    api.maybeSingle = async () => ({ data: null, error: null })
    api.then = (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: [], error: null }).then(...args)
    return api
  }),
  channel: vi.fn((_name: string) => {
    const channel: Record<string, unknown> = {}
    channel.on = () => channel
    channel.subscribe = () => channel
    channel.send = async () => 'ok'
    channel.track = async () => 'ok'
    channel.presenceState = () => ({})
    return channel
  }),
  removeChannel: vi.fn(async () => 'ok'),
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
  }
}

const auth = { userId: ref<string | null>(null), isAuthenticated: ref(false) }

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => auth)

/** Every record_post_view call's arguments, oldest first. */
function viewCalls(): Record<string, unknown>[] {
  return client.rpc.mock.calls
    .filter((call) => call[0] === 'record_post_view')
    .map((call) => call[1] as Record<string, unknown>)
}

describe('useRecordPostView', () => {
  beforeEach(() => {
    // The recorded set is module-level by design (it is shared by every surface
    // that can open a post), so it outlives a test unless cleared.
    __resetRecordedPostViews()
    localStorage.removeItem(VIEWER_KEY_STORAGE)
    client.rpc.mockClear()
    state.total = 12
    state.rpcThrows = false
    auth.userId.value = null
  })

  it('sends the device token when signed out, and returns the new total', async () => {
    const { recordPostView } = useRecordPostView()

    const total = await recordPostView('post-1')

    expect(total).toBe(12)
    expect(viewCalls()).toHaveLength(1)
    expect(viewCalls()[0]!.p_post_id).toBe('post-1')
    expect(viewCalls()[0]!.p_viewer_key).toBe(localStorage.getItem(VIEWER_KEY_STORAGE))
    expect(viewCalls()[0]!.p_viewer_key).toBeTruthy()
  })

  it('reuses one token across different posts, so one device is one viewer', async () => {
    const { recordPostView } = useRecordPostView()

    await recordPostView('post-1')
    await recordPostView('post-2')

    const keys = viewCalls().map((args) => args.p_viewer_key)
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(keys[1])
  })

  it('sends no token when signed in — the server dedupes by profile id', async () => {
    auth.userId.value = 'me'
    const { recordPostView } = useRecordPostView()

    await recordPostView('post-1')

    expect(viewCalls()[0]!.p_viewer_key).toBeNull()
  })

  it('asks once per post per session, however often it is reopened', async () => {
    const { recordPostView } = useRecordPostView()

    await recordPostView('post-1')
    const second = await recordPostView('post-1')
    await recordPostView('post-1')

    expect(viewCalls()).toHaveLength(1)
    // Nothing was recorded the second time, and it must not claim otherwise.
    expect(second).toBeNull()
  })

  it('shares that memory across composable instances', async () => {
    await useRecordPostView().recordPostView('post-1')
    await useRecordPostView().recordPostView('post-1')

    expect(viewCalls()).toHaveLength(1)
  })

  it('retries a post whose call failed, rather than losing the view forever', async () => {
    const { recordPostView } = useRecordPostView()

    state.rpcThrows = true
    await expect(recordPostView('post-1')).resolves.toBeNull()
    expect(viewCalls()).toHaveLength(1)

    state.rpcThrows = false
    await expect(recordPostView('post-1')).resolves.toBe(12)
    expect(viewCalls()).toHaveLength(2)
  })

  it('does not call for a missing id', async () => {
    const { recordPostView } = useRecordPostView()

    await recordPostView(null)
    await recordPostView(undefined)
    await recordPostView('')

    expect(viewCalls()).toHaveLength(0)
  })

  it('returns null when the RPC answers with something that is not a number', async () => {
    state.total = null
    const { recordPostView } = useRecordPostView()

    await expect(recordPostView('post-1')).resolves.toBeNull()
  })

  it('still records for a signed-in viewer when storage refuses (private mode)', async () => {
    auth.userId.value = 'me'
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    try {
      await useRecordPostView().recordPostView('post-1')
    } finally {
      getItem.mockRestore()
    }

    // Signed in, so the token was never needed. The anonymous case degrades to a
    // null key — the RPC then inserts nothing, which is why it is not deduped but
    // simply not recorded.
    expect(viewCalls()).toHaveLength(1)
    expect(viewCalls()[0]!.p_viewer_key).toBeNull()
  })
})
