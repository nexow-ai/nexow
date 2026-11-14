// useChatRoomModeration — moderating a room from the client (0208). What must hold:
//   * every action is the matching RPC with the room and target; nothing writes tables;
//   * the RPCs' error tokens become the i18n codes the UI shows; a missing RPC (0208 not
//     applied) is `unavailable` and turns the feature off;
//   * the viewer's own mute and staff flag are read on open; expired restrictions don't count.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const db = vi.hoisted(() => ({
  rpc: vi.fn(async (_fn: string, _args: Record<string, unknown>) => ({ data: null, error: null as null | { message?: string, code?: string } })),
  ownMute: null as null | Record<string, unknown>,
  official: false
}))

function chain(table: string) {
  const c: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order', 'limit', 'in']) c[m] = () => c
  c.maybeSingle = async () => ({
    data: table === 'chat_room_restrictions' ? db.ownMute : { is_official: db.official },
    error: null
  })
  c.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null })
  return c
}

mockNuxtImport('useSupabaseClient', () => () => ({ rpc: db.rpc, from: (t: string) => chain(t) }))
mockNuxtImport('useAuth', () => () => ({ userId: ref('me') }))

const { useChatRoomModeration, moderationError, restrictionActive } = await import('~/composables/community/useChatRoomModeration')

beforeEach(() => {
  db.rpc.mockReset().mockResolvedValue({ data: null, error: null })
  db.ownMute = null
  db.official = false
})

describe('moderationError', () => {
  it('maps the RPC tokens', () => {
    expect(moderationError({ message: 'not_allowed' })).toBe('notAllowed')
    expect(moderationError({ message: 'pin_limit' })).toBe('pinLimit')
    expect(moderationError({ message: 'too_many_moderators' })).toBe('tooManyModerators')
    expect(moderationError({ message: 'main_room' })).toBe('mainRoom')
    expect(moderationError({ message: 'duplicate' })).toBe('duplicate')
    expect(moderationError({ message: 'boom' })).toBe('failed')
  })

  it('reads a missing function as "not available yet"', () => {
    expect(moderationError({ code: 'PGRST202', message: 'Could not find the function' })).toBe('unavailable')
  })
})

describe('restrictionActive', () => {
  it('counts lasting and unexpired restrictions only', () => {
    const now = Date.parse('2026-11-14T10:00:00Z')
    expect(restrictionActive({ expiresAt: null }, now)).toBe(true)
    expect(restrictionActive({ expiresAt: '2026-11-14T11:00:00Z' }, now)).toBe(true)
    expect(restrictionActive({ expiresAt: '2026-11-14T09:00:00Z' }, now)).toBe(false)
  })
})

describe('useChatRoomModeration', () => {
  it('sends each action as its RPC, for this room', async () => {
    const mod = useChatRoomModeration('room-1')
    await mod.pin('m1', true)
    await mod.setRole('p1', 'moderator')
    await mod.mute('p1', 60)
    await mod.ban('p2', 'spam', 7)
    await mod.kick('p3')
    await mod.setSlowMode(30)
    await mod.report('m2', 'harassment')
    expect(db.rpc.mock.calls).toEqual([
      ['set_chat_message_pinned', { p_message: 'm1', p_pinned: true }],
      ['set_chat_room_member_role', { p_room: 'room-1', p_profile: 'p1', p_role: 'moderator' }],
      ['mute_chat_room_member', { p_room: 'room-1', p_profile: 'p1', p_minutes: 60, p_reason: null }],
      ['ban_chat_room_member', { p_room: 'room-1', p_profile: 'p2', p_reason: 'spam', p_days: 7 }],
      ['kick_chat_room_member', { p_room: 'room-1', p_profile: 'p3' }],
      ['set_chat_room_slow_mode', { p_room: 'room-1', p_seconds: 30 }],
      ['report_chat_room_content', { p_room: 'room-1', p_message: 'm2', p_reason: 'harassment', p_detail: null }]
    ])
  })

  it('turns itself off when the database doesn\'t have moderation yet', async () => {
    db.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })
    const mod = useChatRoomModeration('room-1')
    expect(await mod.pin('m1', true)).toEqual({ error: 'unavailable' })
    expect(mod.available.value).toBe(false)
  })

  it('reads the viewer\'s own mute and whether they are staff', async () => {
    db.ownMute = { profile_id: 'me', kind: 'mute', reason: null, expires_at: new Date(Date.now() + 60_000).toISOString(), created_at: new Date().toISOString() }
    db.official = true
    const mod = useChatRoomModeration('room-1')
    await mod.loadOwn()
    expect(mod.muted.value).toBe(true)
    expect(mod.isStaff.value).toBe(true)
  })

  it('doesn\'t hold an expired mute against the viewer', async () => {
    db.ownMute = { profile_id: 'me', kind: 'mute', reason: null, expires_at: new Date(Date.now() - 60_000).toISOString(), created_at: new Date().toISOString() }
    const mod = useChatRoomModeration('room-1')
    await mod.loadOwn()
    expect(mod.muted.value).toBe(false)
  })
})
