// @vitest-environment node
//
// useDmGroups: the group-DM inbox singleton behind the Messages tab and the
// header's unread badge.
//
// The interesting logic is entirely in the unread predicate — it joins two
// independent reads (the group rows and the viewer's own membership cursor) and
// gets three chances to be wrong: counting your own message as unread, counting
// an empty group as unread, and comparing the timestamps the wrong way round.
// Everything else that matters is a seam: the RPC's raised rules must become
// i18n codes the dialog can render, markRead must scope its UPDATE to the
// viewer's own membership row, and the realtime channel must be re-created per
// subscription (a fixed topic hands back an already-subscribed channel).
//
// Node environment: no DOM, no mount — mockNuxtImport still swaps the Nuxt
// auto-imports without paying for a Nuxt boot.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useDmGroups } from '~/composables/community/useDmGroups'

interface GroupRow {
  id: string
  creator_id: string
  title: string
  last_message_at: string
  last_message_preview: string | null
  last_message_sender_id: string | null
}

interface MemberRow { group_id: string, last_read_at: string | null }

interface InboxRow {
  id: string
  creator_id: string
  title: string
  last_message_at: string | null
  last_message_preview: string | null
  last_message_sender_id: string | null
  joined_at: string
  left_at: string | null
  removed: boolean
  last_read_at: string | null
  unread_count: number
  archived_at: string | null
}

type Handler = (payload: { new?: unknown }) => void

const { authMock } = vi.hoisted(() => ({
  authMock: { userId: { value: 'viewer-1' as string | null } }
}))

const state = {
  groupRows: [] as GroupRow[],
  memberRows: [] as MemberRow[],
  selects: [] as string[],
  updates: [] as Array<{ table: string, values: Record<string, unknown>, filters: Record<string, unknown> }>,
  rpcCalls: [] as Array<{ fn: string, args: Record<string, unknown> }>,
  inboxRows: null as InboxRow[] | null,
  inboxCalls: 0,
  rpcData: 'grp-new' as string | null,
  rpcError: null as { message: string } | null,
  topics: [] as string[],
  bindings: [] as Array<Record<string, unknown>>,
  handlers: [] as Handler[]
}

function selectChain(table: string) {
  state.selects.push(table)
  const result = () => Promise.resolve({
    data: table === 'dm_groups' ? state.groupRows : state.memberRows,
    error: null
  })
  const links: Record<string, unknown> = {
    eq: () => links,
    order: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

function updateChain(table: string, values: Record<string, unknown>) {
  const filters: Record<string, unknown> = {}
  state.updates.push({ table, values, filters })
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { filters[column] = value; return links },
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ error: null }).then(...args)
  }
  return links
}

const channelMock = {
  on: vi.fn((_type: string, opts: Record<string, unknown>, cb: Handler) => {
    state.bindings.push(opts)
    state.handlers.push(cb)
    return channelMock
  }),
  subscribe: vi.fn(() => channelMock)
}

const client = {
  from: vi.fn((table: string) => ({
    select: () => selectChain(table),
    update: (values: Record<string, unknown>) => updateChain(table, values)
  })),
  rpc: vi.fn((fn: string, args: Record<string, unknown>) => {
    // The inbox read: missing (PGRST202) unless a case gives it rows.
    if (fn === 'dm_inbox_groups') {
      state.inboxCalls++
      return Promise.resolve(state.inboxRows
        ? { data: state.inboxRows, error: null }
        : { data: null, error: { code: 'PGRST202', message: 'not found' } })
    }
    state.rpcCalls.push({ fn, args })
    return Promise.resolve({ data: state.rpcError ? null : state.rpcData, error: state.rpcError })
  }),
  channel: vi.fn((topic: string) => {
    state.topics.push(topic)
    return channelMock
  }),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)

function group(over: Partial<GroupRow> = {}): GroupRow {
  return {
    id: 'g1',
    creator_id: 'peer-a',
    title: 'Desk',
    last_message_at: '2026-07-30T12:00:00.000Z',
    last_message_preview: 'hello',
    last_message_sender_id: 'peer-a',
    ...over
  }
}

/** Fire the postgres_changes handler the composable bound, then let load() settle. */
async function emitChange(): Promise<void> {
  for (const cb of state.handlers) cb({ new: {} })
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('useDmGroups', () => {
  beforeEach(async () => {
    state.groupRows = []
    state.memberRows = []
    authMock.userId.value = 'viewer-1'
    // Module singleton: clear the list and the channel the previous case left behind…
    const store = useDmGroups()
    store.stopRealtime()
    await store.load()
    // …then start recording, so the reset above is invisible to the assertions.
    state.selects = []
    state.updates = []
    state.rpcCalls = []
    state.inboxRows = null
    state.inboxCalls = 0
    state.rpcData = 'grp-new'
    state.rpcError = null
    state.topics = []
    state.bindings = []
    state.handlers = []
    vi.clearAllMocks()
  })

  it('clears the inbox and issues no query while signed out', async () => {
    state.groupRows = [group()]
    authMock.userId.value = null

    const store = useDmGroups()
    await store.load()

    expect(store.groups.value).toEqual([])
    expect(state.selects).toEqual([])
    expect(store.loading.value).toBe(false)
  })

  it('marks a group unread only for a peer message past the viewer own read cursor', async () => {
    state.groupRows = [
      // Never opened: no membership cursor at all.
      group({ id: 'g-new', last_message_sender_id: 'peer-a' }),
      // The viewer sent it — "You: " prefix, never a badge.
      group({ id: 'g-mine', last_message_sender_id: 'viewer-1' }),
      // Created but never written to.
      group({ id: 'g-empty', last_message_preview: null, last_message_sender_id: null }),
      // Read after the last message landed.
      group({ id: 'g-read', last_message_at: '2026-07-30T12:00:00.000Z' }),
      // Read before it landed.
      group({ id: 'g-stale', last_message_at: '2026-07-30T12:00:00.000Z' })
    ]
    state.memberRows = [
      { group_id: 'g-mine', last_read_at: '2026-07-01T00:00:00.000Z' },
      { group_id: 'g-read', last_read_at: '2026-07-30T12:00:01.000Z' },
      { group_id: 'g-stale', last_read_at: '2026-07-30T11:59:59.000Z' }
    ]

    const store = useDmGroups()
    await store.load()

    const byId = new Map(store.groups.value.map((g) => [g.id, g]))
    expect(byId.get('g-new')!.unread).toBe(true)
    expect(byId.get('g-mine')!.unread).toBe(false)
    expect(byId.get('g-mine')!.lastMessageMine).toBe(true)
    expect(byId.get('g-empty')!.unread).toBe(false)
    expect(byId.get('g-read')!.unread).toBe(false)
    expect(byId.get('g-stale')!.unread).toBe(true)
    expect(store.unreadGroupCount.value).toBe(2)

    // The row the list renders from carries the denormalized preview.
    expect(byId.get('g-new')!).toMatchObject({
      title: 'Desk',
      creatorId: 'peer-a',
      lastMessagePreview: 'hello',
      lastMessageAt: '2026-07-30T12:00:00.000Z'
    })
  })

  it('reads the inbox from the viewer own window once dm_inbox_groups exists, without the groups they left', async () => {
    const row = (over: Partial<InboxRow>): InboxRow => ({
      id: 'g1',
      creator_id: 'peer-a',
      title: 'Desk',
      last_message_at: '2026-07-30T12:00:00.000Z',
      last_message_preview: 'after you joined',
      last_message_sender_id: 'peer-a',
      joined_at: '2026-07-30T11:00:00.000Z',
      left_at: null,
      removed: false,
      last_read_at: null,
      unread_count: 2,
      archived_at: null,
      ...over
    })
    state.inboxRows = [
      row({ id: 'g-new' }),
      // Added a moment ago, nothing said since: no backlog line, no badge.
      row({ id: 'g-quiet', last_message_at: null, last_message_preview: null, last_message_sender_id: null, unread_count: 0 }),
      row({ id: 'g-left', left_at: '2026-07-30T12:30:00.000Z' })
    ]
    state.groupRows = [group({ id: 'legacy' })]

    const store = useDmGroups()
    await store.load()

    expect(state.inboxCalls).toBe(1)
    expect(state.selects).toEqual([])
    expect(store.groups.value.map((g) => g.id)).toEqual(['g-new', 'g-quiet'])
    expect(store.groups.value[0]).toMatchObject({ unread: true, lastMessagePreview: 'after you joined' })
    expect(store.groups.value[1]).toMatchObject({
      unread: false,
      lastMessagePreview: null,
      lastMessageAt: '2026-07-30T11:00:00.000Z'
    })
  })

  it('createGroup refuses while signed out and translates each raised rule', async () => {
    const store = useDmGroups()

    authMock.userId.value = null
    expect(await store.createGroup('Desk', ['peer-a'])).toEqual({ error: 'notSignedIn' })
    expect(state.rpcCalls).toEqual([])

    authMock.userId.value = 'viewer-1'
    const cases: Array<[string, string]> = [
      ['new row violates ... not_a_friend', 'notAFriend'],
      ['members_required', 'membersRequired'],
      ['too_many_members', 'tooManyMembers'],
      ['could not connect to server', 'failed']
    ]
    for (const [message, code] of cases) {
      state.rpcError = { message }
      expect(await store.createGroup('Desk', ['peer-a'])).toEqual({ error: code })
    }

    // A silent RPC (no row back) is a failure too, not a group with no id.
    state.rpcError = null
    state.rpcData = null
    expect(await store.createGroup('Desk', ['peer-a'])).toEqual({ error: 'failed' })
  })

  it('createGroup sends the title and members, then re-reads the inbox so the new group shows', async () => {
    state.groupRows = [group({ id: 'g-new' })]
    const store = useDmGroups()

    const result = await store.createGroup('  Desk  ', ['peer-a', 'peer-b'])

    expect(result).toEqual({ groupId: 'grp-new' })
    expect(state.rpcCalls).toEqual([
      { fn: 'create_dm_group', args: { p_title: '  Desk  ', p_members: ['peer-a', 'peer-b'] } }
    ])
    expect(store.groups.value.map((g) => g.id)).toEqual(['g-new'])
  })

  it('markRead drops the badge immediately and advances only the viewer own membership row', async () => {
    state.groupRows = [group({ id: 'g1' })]
    const store = useDmGroups()
    await store.load()
    expect(store.unreadGroupCount.value).toBe(1)

    const before = Date.now()
    await store.markRead('g1')

    expect(store.groups.value[0]!.unread).toBe(false)
    expect(store.unreadGroupCount.value).toBe(0)
    expect(state.updates).toHaveLength(1)
    const write = state.updates[0]!
    expect(write.table).toBe('dm_group_members')
    expect(write.filters).toEqual({ group_id: 'g1', profile_id: 'viewer-1' })
    expect(Date.parse(write.values.last_read_at as string)).toBeGreaterThanOrEqual(before)
  })

  it('markRead writes nothing while signed out, and tolerates a group not on screen', async () => {
    const store = useDmGroups()

    authMock.userId.value = null
    await store.markRead('g1')
    expect(state.updates).toEqual([])

    authMock.userId.value = 'viewer-1'
    await store.markRead('never-loaded')
    expect(state.updates).toHaveLength(1)
    expect(state.updates[0]!.filters).toEqual({ group_id: 'never-loaded', profile_id: 'viewer-1' })
  })

  it('subscribes RLS-wide (no column filter) and re-pulls the ordered list on any change', async () => {
    const store = useDmGroups()
    store.startRealtime()

    expect(state.topics[0]).toMatch(/^dm-groups-\d+$/)
    // A column filter here would drop groups the viewer was just added to.
    expect(state.bindings[0]).toEqual({ event: '*', schema: 'public', table: 'dm_groups' })

    state.groupRows = [group({ id: 'g-live' })]
    await emitChange()
    expect(store.groups.value.map((g) => g.id)).toEqual(['g-live'])
  })

  it('re-subscribing drops the old channel and takes a fresh topic', () => {
    const store = useDmGroups()
    store.startRealtime()
    store.startRealtime()

    expect(client.removeChannel).toHaveBeenCalledTimes(1)
    expect(state.topics).toHaveLength(2)
    expect(state.topics[0]).not.toBe(state.topics[1])

    store.stopRealtime()
    expect(client.removeChannel).toHaveBeenCalledTimes(2)
    store.stopRealtime()
    expect(client.removeChannel).toHaveBeenCalledTimes(2)
  })

  it('opens no channel while signed out', () => {
    authMock.userId.value = null
    useDmGroups().startRealtime()
    expect(client.channel).not.toHaveBeenCalled()
  })
})
