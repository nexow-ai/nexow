// The room directory follows rooms going live (and ending) without a reload: an UPDATE on
// chat_rooms patches the listed room in place; rooms not in the list are left alone, and
// the order doesn't move.
import { describe, it, expect, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const rt = vi.hoisted(() => ({
  handler: null as null | ((payload: { new: Record<string, unknown> }) => void),
  removed: 0
}))

const roomRows = [
  { id: 'a', title: 'A', description: null, member_count: 1, cover_url: null, cover_kind: null, message_count: 0, asset_count: 0, created_at: '2026-11-01T00:00:00Z', last_message_at: '2026-11-13T10:00:00Z' },
  { id: 'b', title: 'B', description: null, member_count: 1, cover_url: null, cover_kind: null, message_count: 0, asset_count: 0, created_at: '2026-11-01T00:00:00Z', last_message_at: '2026-11-13T09:00:00Z' }
]

function chain(rows: unknown[]) {
  const c: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order', 'ilike', 'in', 'gt']) c[m] = () => c
  c.range = () => Promise.resolve({ data: rows, error: null })
  c.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null })
  return c
}

const client = {
  // chat_room_directory (0210) isn't on this database: the composable falls back to the select.
  rpc: vi.fn(async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })),
  from: vi.fn((table: string) => chain(table === 'chat_rooms' ? roomRows : [])),
  channel: vi.fn(() => {
    const ch = {
      on: vi.fn((_e: string, _f: unknown, fn: (payload: { new: Record<string, unknown> }) => void) => {
        rt.handler = fn
        return ch
      }),
      subscribe: vi.fn(() => ch)
    }
    return ch
  }),
  removeChannel: vi.fn(async () => { rt.removed++ })
}
mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => ({ userId: ref('viewer') }))

const { useChatRoomDirectory } = await import('~/composables/community/useChatRoomDirectory')

describe('useChatRoomDirectory — live', () => {
  it('patches a listed room when it goes live and when it ends, in place', async () => {
    const dir = useChatRoomDirectory()
    await dir.search('')
    expect(dir.rooms.value.map((r) => r.id)).toEqual(['a', 'b'])
    dir.startLive()
    expect(client.channel).toHaveBeenCalledTimes(1)

    rt.handler!({ new: { ...roomRows[1], live_started_at: '2026-11-13T21:00:00Z', last_message_at: '2026-11-13T21:00:00Z' } })
    expect(dir.rooms.value.find((r) => r.id === 'b')!.liveStartedAt).toBe('2026-11-13T21:00:00Z')
    expect(dir.rooms.value.map((r) => r.id)).toEqual(['a', 'b'])

    rt.handler!({ new: { ...roomRows[1], live_started_at: null } })
    expect(dir.rooms.value.find((r) => r.id === 'b')!.liveStartedAt).toBeNull()

    // A room the directory doesn't show isn't added.
    rt.handler!({ new: { ...roomRows[0], id: 'zzz', live_started_at: '2026-11-13T21:00:00Z' } })
    expect(dir.rooms.value).toHaveLength(2)

    dir.stopLive()
    expect(rt.removed).toBe(1)
  })
})

describe('useChatRoomDirectory — sorted (0210)', () => {
  it('asks chat_room_directory for the order and category, and reads live state and category back', async () => {
    client.rpc.mockResolvedValueOnce({
      data: [{ id: 'r9', title: 'Desk', description: null, category: 'crypto', member_count: 3, cover_url: null, cover_kind: null, message_count: 1, asset_count: 0, created_at: '2026-11-01T00:00:00Z', last_message_at: '2026-11-14T00:00:00Z', live_started_at: '2026-11-14T09:00:00Z', live_now: true, is_member: false }],
      error: null
    } as never)
    const dir = useChatRoomDirectory()
    await dir.search('desk', { sort: 'live', category: 'crypto' })
    expect(client.rpc).toHaveBeenLastCalledWith('chat_room_directory', { p_sort: 'live', p_category: 'crypto', p_query: 'desk', p_limit: 21, p_offset: 0 })
    expect(dir.rooms.value[0]).toMatchObject({ id: 'r9', category: 'crypto', liveStartedAt: '2026-11-14T09:00:00Z', isMember: false })
    expect(dir.sortable.value).toBe(true)
  })
})
