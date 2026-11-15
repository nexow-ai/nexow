// Rooms as phone-shaped cards: the room's picture or video fills the card (generated art when
// it has none), the glass says what the room is and how lively it is, and its owner can give
// it a new cover from the card. "My rooms" lays them out in a grid.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import RoomCard, { type RoomCardData } from '~/components/community/RoomCard.vue'
import ChatRoomList from '~/components/community/ChatRoomList.vue'

const room = (over: Partial<RoomCardData> = {}): RoomCardData => ({
  id: 'r1',
  kind: 'public',
  title: 'Crypto night',
  description: 'BTC, ETH and everything in between',
  coverUrl: null,
  coverKind: null,
  memberCount: 12,
  onlineCount: 3,
  assetCount: 4,
  messageCount: 128,
  lastMessageAt: new Date().toISOString(),
  lastMessagePreview: 'Funding just flipped',
  unread: true,
  ...over
})

describe('CommunityRoomCard', () => {
  it('fills the card with the room\'s picture, and the glass says what the room is', async () => {
    const wrapper = await mountSuspended(RoomCard, { props: { room: room({ coverUrl: 'https://x.io/c.jpg', coverKind: 'image' }) } })
    expect(wrapper.find('img[src="https://x.io/c.jpg"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Crypto night')
    expect(wrapper.text()).toContain('Funding just flipped')
    expect(wrapper.text()).toContain('128')
  })

  it('plays a video cover as a muted loop', async () => {
    const wrapper = await mountSuspended(RoomCard, { props: { room: room({ coverUrl: 'https://x.io/c.mp4', coverKind: 'video' }) } })
    const video = wrapper.find('video')
    expect(video.attributes('src')).toBe('https://x.io/c.mp4')
    expect(video.attributes('loop')).toBeDefined()
  })

  it('gives a room without a cover its own art', async () => {
    const wrapper = await mountSuspended(RoomCard, { props: { room: room() } })
    expect(wrapper.find('[data-testid="room-card-art"]').exists()).toBe(true)
  })

  it('names a media message instead of showing its raw token', async () => {
    const photo = await mountSuspended(RoomCard, { props: { room: room({ lastMessagePreview: '[image]' }) } })
    expect(photo.text()).toContain('📷 Photo')
    expect(photo.text()).not.toContain('[image]')
    const video = await mountSuspended(RoomCard, { props: { room: room({ lastMessagePreview: '[video]', lastMessageMine: true }) } })
    expect(video.text()).toContain('🎬 Video')
  })

  it('opens from anywhere on the card', async () => {
    const wrapper = await mountSuspended(RoomCard, { props: { room: room() } })
    await wrapper.find('button[aria-label="Open Crypto night"]').trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)
  })

  it('offers its owner a new cover, and only its owner', async () => {
    const visitor = await mountSuspended(RoomCard, { props: { room: room() } })
    expect(visitor.find('[data-testid="room-card-cover"]').exists()).toBe(false)

    const owner = await mountSuspended(RoomCard, { props: { room: room(), editable: true } })
    const input = owner.find('input[type="file"]')
    const file = new File(['x'], 'cover.png', { type: 'image/png' })
    Object.defineProperty(input.element, 'files', { value: [file] })
    await input.trigger('change')
    expect(owner.emitted('changeCover')?.[0]).toEqual([file])
  })
})

const holder = vi.hoisted(() => ({ rooms: null as unknown as { value: unknown[] } }))
const setRoomCover = vi.hoisted(() => vi.fn(async () => ({})))
const uploadRoomCover = vi.hoisted(() => vi.fn(async () => ({ url: 'https://x.io/new.jpg', kind: 'image' })))
mockNuxtImport('useAuth', () => () => ({ userId: ref('me') }))
vi.mock('~/composables/community/useChatRooms', async () => {
  const vue = await import('vue')
  holder.rooms = vue.ref([])
  return { useChatRooms: () => ({ rooms: holder.rooms, loading: vue.ref(false), setRoomCover }) }
})
vi.mock('~/composables/community/useChatMediaUpload', () => ({
  useChatMediaUpload: () => ({ uploadRoomCover })
}))

describe('CommunityChatRoomList — My rooms as a grid', () => {
  beforeEach(() => {
    setRoomCover.mockClear()
    uploadRoomCover.mockClear()
    holder.rooms.value = [
      { ...room({ id: 'main', kind: 'main', title: 'Main' }), creatorId: null, viewerRole: null },
      // Owned by role: the room's creator left and ownership passed to the viewer.
      { ...room({ id: 'mine', title: 'My room' }), creatorId: 'someone-who-left', viewerRole: 'owner' },
      { ...room({ id: 'theirs', title: 'Their room' }), creatorId: 'me', viewerRole: 'member' }
    ]
  })

  it('lays every room out as a card', async () => {
    const wrapper = await mountSuspended(ChatRoomList)
    expect(wrapper.findAll('[data-testid="room-card"]')).toHaveLength(3)
  })

  it('lets the owner change their room\'s cover from its card, and no one else', async () => {
    const wrapper = await mountSuspended(ChatRoomList)
    const buttons = wrapper.findAll('[data-testid="room-card-cover"]')
    expect(buttons).toHaveLength(1)
    const input = wrapper.findAll('[data-testid="room-card"]')[1]!.find('input[type="file"]')
    const file = new File(['x'], 'c.png', { type: 'image/png' })
    Object.defineProperty(input.element, 'files', { value: [file] })
    await input.trigger('change')
    await flushPromises()
    expect(uploadRoomCover).toHaveBeenCalledWith(file, 'me')
    expect(setRoomCover).toHaveBeenCalledWith('mine', { url: 'https://x.io/new.jpg', kind: 'image' })
  })
})
