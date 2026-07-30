// useProfileBoards' realtime feed. Migration 0070 published both board tables and
// left the subscriber for later, so a link saved from the phone's share sheet — the
// flow boards exist for — never reached the desktop. These cover the subscription
// shape, what a remote event actually re-reads, the coalescing, and the account
// rebind.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useProfileBoards } from '~/composables/account/useProfileBoards'

const { authMock, state } = vi.hoisted(() => ({
  authMock: { userId: { value: 'uid-1' as string | null }, isAuthenticated: { value: true } },
  state: {
    reads: [] as string[],
    channels: [] as string[],
    bindings: [] as Array<Record<string, unknown>>
  }
}))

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

function selectChain(table: string) {
  state.reads.push(table)
  const result = () => Promise.resolve({ data: [], error: null })
  const links: Record<string, unknown> = {
    eq: () => links,
    order: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({ select: () => selectChain(table) })),
  channel: vi.fn((topic: string) => {
    state.channels.push(topic)
    return channelMock
  }),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)
mockNuxtImport('useAuthModal', () => () => ({ openAuth: vi.fn() }))

function flush(ms = 0) {
  return new Promise((r) => setTimeout(r, ms))
}

/** Fire the handler bound for one of the two tables. */
function emitChange(index: number) {
  const handler = channelMock.on.mock.calls[index]?.[2] as ((p: unknown) => void) | undefined
  handler?.({ new: { id: 'x' } })
}

describe('useProfileBoards realtime feed', () => {
  beforeEach(() => {
    const store = useProfileBoards()
    store.stopBoardsFeed()
    store.itemsByBoard.value = {}
    store.savedLinks.value = []
    useState<boolean>('nexow-saved-links-loaded', () => false).value = false
    authMock.userId.value = 'uid-1'
    state.reads = []
    state.channels = []
    state.bindings = []
    subscribeCb = null
    vi.clearAllMocks()
  })

  it('subscribes both board tables, filtered on the owner', () => {
    const { startBoardsFeed } = useProfileBoards()
    startBoardsFeed('')
    expect(client.channel).not.toHaveBeenCalled()

    startBoardsFeed('uid-1')
    expect(state.channels[0]).toMatch(/^profile-boards:uid-1:/)
    expect(state.bindings[0]).toMatchObject({ table: 'profile_boards', filter: 'profile_id=eq.uid-1' })
    expect(state.bindings[1]).toMatchObject({ table: 'profile_board_items', filter: 'profile_id=eq.uid-1' })
  })

  it('re-reads the board list and the items of every OPEN board, once per burst', async () => {
    const store = useProfileBoards()
    store.startBoardsFeed('uid-1')
    await store.loadItems('b1')
    state.reads = []

    emitChange(0)
    emitChange(1)
    emitChange(0)
    await flush(400)
    expect(state.reads).toEqual(['profile_boards', 'profile_board_items'])
  })

  it('leaves the Saved feed alone until something has loaded it', async () => {
    const store = useProfileBoards()
    store.startBoardsFeed('uid-1')

    emitChange(1)
    await flush(400)
    // Only the board list — nothing has opened a board or the Saved view yet.
    expect(state.reads).toEqual(['profile_boards'])

    await store.loadSavedLinks()
    state.reads = []
    emitChange(1)
    await flush(400)
    // An empty Saved list is still a LOADED one: it has to be re-read, or the link
    // the phone just saved never appears.
    expect(state.reads).toEqual(['profile_boards', 'profile_board_items'])
  })

  it('re-reads on every (re)subscribe — a dead socket replays nothing', async () => {
    const store = useProfileBoards()
    store.startBoardsFeed('uid-1')
    state.reads = []

    subscribeCb?.('SUBSCRIBED')
    await flush(400)
    expect(state.reads).toEqual(['profile_boards'])
  })

  it('rebinds on an account switch', () => {
    const { startBoardsFeed } = useProfileBoards()
    startBoardsFeed('uid-1')
    startBoardsFeed('uid-2')
    expect(client.removeChannel).toHaveBeenCalled()
    expect(state.channels[1]).toMatch(/^profile-boards:uid-2:/)
    expect(state.bindings[2]).toMatchObject({ filter: 'profile_id=eq.uid-2' })
  })
})
