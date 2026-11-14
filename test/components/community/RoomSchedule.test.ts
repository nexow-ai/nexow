// Scheduled lives and Discover's "Live now" (0211): the bar above a room's thread shows the
// next live and takes an RSVP (the host can call it off instead); the Discover row lists live
// rooms and opens one; neither shows anything when there's nothing to show.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import RoomScheduleBar from '~/components/community/RoomScheduleBar.vue'
import LiveRoomsRail from '~/components/community/LiveRoomsRail.vue'
import type { ChatRoomSummary } from '~/composables/community/useChatRooms'

const db = vi.hoisted(() => ({
  schedule: null as null | Record<string, unknown>,
  rsvp: null as null | Record<string, unknown>,
  rpc: vi.fn()
}))
function chain(table: string) {
  const c: Record<string, unknown> = {}
  c.select = () => c
  c.eq = () => c
  c.maybeSingle = async () => ({ data: table === 'chat_room_live_schedules' ? db.schedule : db.rsvp, error: null })
  return c
}
mockNuxtImport('useSupabaseClient', () => () => ({ from: chain, rpc: db.rpc }))
mockNuxtImport('useAuth', () => () => ({ userId: ref('me') }))

const room = (over: Partial<ChatRoomSummary> = {}) => ({
  id: 'r1', kind: 'public', title: 'Desk', description: null, creatorId: null, memberCount: 3, coverUrl: null, coverKind: null,
  messageCount: 0, assetCount: 0, onlineCount: 0, createdAt: '', lastMessageAt: '', lastMessagePreview: null, lastMessageMine: false,
  unread: false, liveStartedAt: null, liveSessionId: null, viewerRole: 'member', slowModeSeconds: 0, notifyLevel: 'all', category: null,
  nextLiveAt: '2026-11-20T18:00:00Z', nextLiveScheduleId: 's1', screenSessionId: null, ...over
}) as ChatRoomSummary

beforeEach(() => {
  db.schedule = { id: 's1', title: 'Weekly AMA', starts_at: '2026-11-20T18:00:00Z', rsvp_count: 4, host_id: 'host' }
  db.rsvp = null
  db.rpc.mockReset()
})

describe('CommunityRoomScheduleBar', () => {
  it('shows the next live and RSVPs', async () => {
    db.rpc.mockResolvedValueOnce({ data: 5, error: null })
    const wrapper = await mountSuspended(RoomScheduleBar, { props: { room: room() } })
    await flushPromises()
    expect(wrapper.text()).toContain('Weekly AMA')
    expect(wrapper.text()).toContain('4 going')
    await wrapper.find('[data-testid="room-schedule-rsvp"]').trigger('click')
    await flushPromises()
    expect(db.rpc).toHaveBeenCalledWith('set_room_live_rsvp', { p_schedule: 's1', p_going: true })
    expect(wrapper.text()).toContain('5 going')
    expect(wrapper.find('[data-testid="room-schedule-rsvp"]').text()).toContain('Going')
  })

  it('lets the host call it off instead', async () => {
    db.schedule = { ...db.schedule!, host_id: 'me' }
    db.rpc.mockResolvedValueOnce({ data: null, error: null })
    const wrapper = await mountSuspended(RoomScheduleBar, { props: { room: room() } })
    await flushPromises()
    expect(wrapper.find('[data-testid="room-schedule-rsvp"]').exists()).toBe(false)
    await wrapper.findAll('button').find((b) => b.text() === 'Call off')!.trigger('click')
    await flushPromises()
    expect(db.rpc).toHaveBeenCalledWith('cancel_room_live_schedule', { p_schedule: 's1' })
    expect(wrapper.find('[data-testid="room-schedule-bar"]').exists()).toBe(false)
  })
})

describe('CommunityLiveRoomsRail', () => {
  it('lists live rooms and opens one', async () => {
    db.rpc.mockResolvedValue({
      data: [{ room_id: 'r7', title: 'Night desk', cover_url: null, cover_kind: null, category: 'crypto', member_count: 9, live_started_at: new Date().toISOString(), host_id: 'h', host_username: 'ana', host_name: 'Ana', host_avatar: null }],
      error: null
    })
    const wrapper = await mountSuspended(LiveRoomsRail)
    await flushPromises()
    expect(db.rpc).toHaveBeenCalledWith('live_rooms_now', { p_limit: 12 })
    expect(wrapper.text()).toContain('Night desk')
    await wrapper.find('button[aria-label="Open Night desk"]').trigger('click')
    expect(wrapper.emitted('open')?.[0]).toEqual(['r7'])
    wrapper.unmount()
  })

  it('is absent when nothing is live (or before 0211)', async () => {
    db.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })
    const wrapper = await mountSuspended(LiveRoomsRail)
    await flushPromises()
    expect(wrapper.find('[data-testid="live-rooms-rail"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
