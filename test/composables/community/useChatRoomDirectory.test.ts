// @vitest-environment node
//
// useChatRoomDirectory: the global public-room browse/search surface. No
// existing analog in this codebase — dm_groups has no directory concept at
// all, since it's closed at creation — so unlike the other Chat composable
// tests this isn't modeled on a DM precedent. The load-bearing behaviors are
// the pagination contract (a page one longer than PAGE_SIZE signals "more",
// and that extra row must never leak into the rendered list) and the
// membership cross-reference (a room the viewer already belongs to must read
// isMember:true without a second round trip per row).

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useChatRoomDirectory } from '~/composables/community/useChatRoomDirectory'

interface RoomRow {
  id: string
  title: string
  description: string | null
  member_count: number
  last_message_at: string
}

const { authMock } = vi.hoisted(() => ({
  authMock: { userId: { value: 'viewer-1' as string | null } }
}))

const state = {
  rooms: [] as RoomRow[],
  memberRoomIds: new Set<string>(),
  membershipQueries: [] as string[][]
}

function roomChain() {
  const q = { titleLike: null as string | null, from: 0, to: Number.POSITIVE_INFINITY }
  const result = () => {
    let rows = [...state.rooms].sort((a, b) => b.last_message_at.localeCompare(a.last_message_at))
    if (q.titleLike) {
      const needle = q.titleLike.replace(/%/g, '').toLowerCase()
      rows = rows.filter((r) => r.title.toLowerCase().includes(needle))
    }
    return Promise.resolve({ data: rows.slice(q.from, q.to + 1), error: null })
  }
  const links: Record<string, unknown> = {
    eq: () => links,
    ilike: (_column: string, pattern: string) => { q.titleLike = pattern; return links },
    order: () => links,
    range: (from: number, to: number) => { q.from = from; q.to = to; return links },
    in: (_column: string, ids: string[]) => {
      state.membershipQueries.push(ids)
      const data = ids.filter((id) => state.memberRoomIds.has(id)).map((id) => ({ room_id: id }))
      return Promise.resolve({ data, error: null })
    },
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

const client = {
  from: vi.fn(() => ({ select: () => roomChain() }))
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)

function room(over: Partial<RoomRow> = {}): RoomRow {
  return {
    id: 'r1',
    title: 'Desk',
    description: null,
    member_count: 3,
    last_message_at: '2026-07-30T12:00:00.000Z',
    ...over
  }
}

/** `count` rooms, newest-activity first, a minute apart. */
function directory(count: number): RoomRow[] {
  return Array.from({ length: count }, (_unused, i) => room({
    id: `room-${i + 1}`,
    title: `Room ${i + 1}`,
    last_message_at: new Date(Date.UTC(2026, 6, 30, 0, i, 0)).toISOString()
  }))
}

describe('useChatRoomDirectory', () => {
  beforeEach(() => {
    state.rooms = []
    state.memberRoomIds = new Set()
    state.membershipQueries = []
    authMock.userId.value = 'viewer-1'
    vi.clearAllMocks()
  })

  it('search("") loads the first page, and a page one longer than PAGE_SIZE (20) signals more', async () => {
    state.rooms = directory(25)
    const dir = useChatRoomDirectory()

    await dir.search('')

    expect(dir.rooms.value).toHaveLength(20)
    expect(dir.hasMore.value).toBe(true)
    expect(dir.loading.value).toBe(false)
  })

  it('a page shorter than PAGE_SIZE means there is nothing more', async () => {
    state.rooms = directory(5)
    const dir = useChatRoomDirectory()

    await dir.search('')

    expect(dir.rooms.value).toHaveLength(5)
    expect(dir.hasMore.value).toBe(false)
  })

  it('loadMore appends the next page without duplicating rows already on screen', async () => {
    state.rooms = directory(45)
    const dir = useChatRoomDirectory()
    await dir.search('')
    // Newest activity first — room-45 has the latest last_message_at.
    expect(dir.rooms.value.map((r) => r.id)[0]).toBe('room-45')

    await dir.loadMore()
    expect(dir.rooms.value).toHaveLength(40)
    expect(dir.hasMore.value).toBe(true)

    await dir.loadMore()
    expect(dir.rooms.value).toHaveLength(45)
    expect(dir.hasMore.value).toBe(false)

    // Exhausted: loadMore is a no-op, no further query fires.
    const before = dir.rooms.value.length
    await dir.loadMore()
    expect(dir.rooms.value).toHaveLength(before)
  })

  it('filters by title (case-insensitive) when a query is given', async () => {
    state.rooms = [room({ id: 'r-trading', title: 'Trading Desk' }), room({ id: 'r-art', title: 'Pixel Art' })]
    const dir = useChatRoomDirectory()

    await dir.search('trading')

    expect(dir.rooms.value.map((r) => r.id)).toEqual(['r-trading'])
  })

  it('marks isMember from the viewer own membership rows, without a per-row round trip', async () => {
    state.rooms = [room({ id: 'r-joined' }), room({ id: 'r-not-joined' })]
    state.memberRoomIds = new Set(['r-joined'])
    const dir = useChatRoomDirectory()

    await dir.search('')

    expect(state.membershipQueries).toHaveLength(1)
    expect(state.membershipQueries[0]).toEqual(expect.arrayContaining(['r-joined', 'r-not-joined']))
    const byId = new Map(dir.rooms.value.map((r) => [r.id, r]))
    expect(byId.get('r-joined')!.isMember).toBe(true)
    expect(byId.get('r-not-joined')!.isMember).toBe(false)
  })

  it('skips the membership lookup entirely while signed out', async () => {
    state.rooms = [room()]
    authMock.userId.value = null
    const dir = useChatRoomDirectory()

    await dir.search('')

    expect(state.membershipQueries).toEqual([])
    expect(dir.rooms.value[0]!.isMember).toBe(false)
  })

  it('a fresh search resets the list and pagination state', async () => {
    state.rooms = directory(25)
    const dir = useChatRoomDirectory()
    await dir.search('')
    expect(dir.rooms.value).toHaveLength(20)

    state.rooms = [room({ id: 'only-match', title: 'Only Match' })]
    await dir.search('Only')

    expect(dir.rooms.value.map((r) => r.id)).toEqual(['only-match'])
    expect(dir.hasMore.value).toBe(false)
  })
})
