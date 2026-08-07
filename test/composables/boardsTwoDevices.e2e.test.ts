// END-TO-END for moodboards across devices, minus the network.
//
// The flow boards exist for is cross-device by construction: you save a link from the
// phone's share sheet (/share → addLinkItem) and look at it on the desktop. Migration
// 0070 published both tables for exactly that and left the subscriber as a follow-up,
// so until now the desktop never found out. The Supabase double here is a pair of
// real little tables plus a channel registry that DISPATCHES postgres_changes to
// matching subscribers, so the path under test is the whole one: peer write → event →
// coalesced re-read → the useState surfaces the You tab renders (board list, the open
// board's items, the Saved feed).

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useProfileBoards } from '~/composables/account/useProfileBoards'
import { triggerWake } from '~/sync/wake'

const USER = 'uid-boards'

type Row = Record<string, unknown>
type ChangeHandler = (payload: { eventType: string, new?: unknown, old?: unknown }) => void

const { boardsTable, itemsTable, subscribers, reads } = vi.hoisted(() => ({
  boardsTable: [] as Record<string, unknown>[],
  itemsTable: [] as Record<string, unknown>[],
  subscribers: [] as { table: string, filter: string, handler: ChangeHandler }[],
  reads: [] as string[]
}))

function board(id: string, over: Row = {}): Row {
  return {
    id,
    profile_id: USER,
    title: `board ${id}`,
    description: null,
    visibility: 'public',
    position: 0,
    cover_url: null,
    is_featured: false,
    created_at: '2026-07-29T00:00:00.000Z',
    updated_at: '2026-07-29T00:00:00.000Z',
    ...over
  }
}

function linkItem(id: string, boardId: string, over: Row = {}): Row {
  return {
    id,
    board_id: boardId,
    profile_id: USER,
    kind: 'link',
    url: `https://example.test/${id}`,
    storage_path: null,
    artifact: null,
    post_id: null,
    position: 0,
    span_x: 1,
    span_y: 1,
    created_at: '2026-07-29T00:00:00.000Z',
    meta: { provider: 'tiktok', title: `saved ${id}` },
    ...over
  }
}

/** A write from the OTHER device, followed by the fan-out the server performs.
 *  DELETE carries the old row — what migration 0085's REPLICA IDENTITY FULL buys. */
function peerInsert(table: 'profile_boards' | 'profile_board_items', row: Row): void {
  ;(table === 'profile_boards' ? boardsTable : itemsTable).push(row)
  dispatch(table, 'INSERT', row)
}

function peerDelete(table: 'profile_boards' | 'profile_board_items', id: string): void {
  const store = table === 'profile_boards' ? boardsTable : itemsTable
  const i = store.findIndex((r) => r.id === id)
  if (i < 0) return
  const [old] = store.splice(i, 1)
  dispatch(table, 'DELETE', old as Row)
}

function dispatch(table: string, eventType: string, row: Row): void {
  for (const s of subscribers) {
    if (s.table !== table) continue
    if (s.filter !== `profile_id=eq.${row.profile_id as string}`) continue
    s.handler({ eventType, new: eventType === 'DELETE' ? undefined : row, old: row })
  }
}

const channelMock = {
  on: vi.fn((_event: string, opts: { table?: string, filter?: string }, handler: ChangeHandler) => {
    subscribers.push({ table: opts.table ?? '', filter: opts.filter ?? '', handler })
    return channelMock
  }),
  subscribe: vi.fn((cb?: (status: string) => void) => {
    cb?.('SUBSCRIBED')
    return channelMock
  })
}

/** select().eq()…order()…limit() over the two arrays, honouring the eq filters the
 *  composable actually uses (profile_id, board_id, kind). */
function selectChain(table: string) {
  reads.push(table)
  const eqs: [string, unknown][] = []
  let limitTo: number | null = null
  const result = () => {
    const source = table === 'profile_boards' ? boardsTable : itemsTable
    let rows = source.filter((r) => eqs.every(([col, val]) => r[col] === val))
    if (limitTo != null) rows = rows.slice(0, limitTo)
    return { data: rows.map((r) => ({ ...r })), error: null }
  }
  const chain: Record<string, unknown> = {
    eq: (col: string, val: unknown) => {
      eqs.push([col, val])
      return chain
    },
    order: () => chain,
    limit: (n: number) => {
      limitTo = n
      return chain
    },
    then: (...args: Parameters<Promise<unknown>['then']>) => Promise.resolve(result()).then(...args)
  }
  return chain
}

const client = {
  from: vi.fn((table: string) => ({ select: () => selectChain(table) })),
  channel: vi.fn(() => channelMock),
  removeChannel: vi.fn(() => {
    subscribers.length = 0
    return Promise.resolve('ok')
  })
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => ({ userId: ref(USER), isAuthenticated: ref(true) }))
mockNuxtImport('useAuthModal', () => () => ({ openAuth: vi.fn() }))

/** Past the 300ms coalesce window plus the re-reads. */
function settle() {
  return new Promise((r) => setTimeout(r, 450))
}

describe('board convergence between devices', () => {
  beforeEach(async () => {
    const store = useProfileBoards()
    store.stopBoardsFeed()
    subscribers.length = 0
    boardsTable.length = 0
    itemsTable.length = 0
    reads.length = 0
    store.itemsByBoard.value = {}
    store.savedLinks.value = []
    useState<boolean>('nexow-saved-links-loaded', () => false).value = false

    boardsTable.push(board('b1', { title: 'Inspiration' }))
    itemsTable.push(linkItem('i1', 'b1'))
    // The You tab is open on board b1, with the Saved view already visited.
    await store.loadOwnBoards()
    await store.loadItems('b1')
    await store.loadSavedLinks()
    store.startBoardsFeed(USER)
    // SUBSCRIBED fires onResync, which arms a refresh — let it land before a case
    // starts counting reads, or it fires mid-assertion and reads as a stray refetch.
    await settle()
    reads.length = 0
  })

  it('a link saved from the phone shows up in Saved and on its board', async () => {
    const store = useProfileBoards()
    expect(store.savedLinks.value.map((i) => i.id)).toEqual(['i1'])

    peerInsert('profile_board_items', linkItem('i2', 'b1', { meta: { provider: 'youtube', title: 'clip' } }))
    await settle()

    expect(store.savedLinks.value.map((i) => i.id).sort()).toEqual(['i1', 'i2'])
    expect(store.itemsFor('b1').map((i) => i.id).sort()).toEqual(['i1', 'i2'])
    // The preview snapshot survives the round trip (parsed, not raw jsonb).
    expect(store.savedLinks.value.find((i) => i.id === 'i2')?.meta?.provider).toBe('youtube')
  })

  it('a board created on another device joins the tab strip', async () => {
    const store = useProfileBoards()
    peerInsert('profile_boards', board('b2', { title: 'Recipes' }))
    await settle()
    expect(store.boards.value.map((b) => b.title).sort()).toEqual(['Inspiration', 'Recipes'])
  })

  it('an item removed elsewhere disappears from the open board', async () => {
    const store = useProfileBoards()
    peerDelete('profile_board_items', 'i1')
    await settle()
    expect(store.itemsFor('b1')).toEqual([])
    expect(store.savedLinks.value).toEqual([])
  })

  it('a burst of saves costs one refresh, and only for what is on screen', async () => {
    const store = useProfileBoards()
    reads.length = 0

    peerInsert('profile_board_items', linkItem('i2', 'b1'))
    peerInsert('profile_board_items', linkItem('i3', 'b1'))
    peerInsert('profile_board_items', linkItem('i4', 'b1'))
    await settle()

    // One pass: the board list, the Saved feed, and the ONE open board's items.
    expect(reads.filter((r) => r === 'profile_boards')).toHaveLength(1)
    expect(reads.filter((r) => r === 'profile_board_items')).toHaveLength(2)
    expect(store.savedLinks.value).toHaveLength(4)
  })

  it('a thawed phone re-reads boards on wake, with no event to go on', async () => {
    const store = useProfileBoards()
    // Saved on the phone while this tab was frozen and its socket quietly dead: no
    // event exists to deliver, so only the wake re-read can close the gap.
    itemsTable.push(linkItem('i7', 'b1'))
    triggerWake()
    await settle()

    expect(store.savedLinks.value.map((i) => i.id).sort()).toEqual(['i1', 'i7'])
    expect(store.itemsFor('b1').map((i) => i.id).sort()).toEqual(['i1', 'i7'])
  })

  it('stopBoardsFeed ends the sync, and another profile\'s rows never triggered it', async () => {
    const store = useProfileBoards()

    // A stranger's board item: the filter is the boundary, so nothing is re-read.
    reads.length = 0
    dispatch('profile_board_items', 'INSERT', linkItem('x1', 'bx', { profile_id: 'someone-else' }))
    await settle()
    expect(reads).toEqual([])

    store.stopBoardsFeed()
    peerInsert('profile_board_items', linkItem('i9', 'b1'))
    await settle()
    expect(reads).toEqual([])
    expect(store.savedLinks.value.map((i) => i.id)).toEqual(['i1'])
  })
})
