// Room moderation on screen: the message "⋯" offers each viewer what they may do (sender:
// delete; moderator: pin, mute, ban, delete; anyone else: report — and no ban in Main), the
// pinned bar steps through pins and lets moderators unpin, and the members panel offers each
// action only to whoever outranks the member.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import RoomMessageMenu from '~/components/community/RoomMessageMenu.vue'
import RoomPinnedBar from '~/components/community/RoomPinnedBar.vue'
import type { ChatRoomMessage } from '~/composables/community/useChatRoomChat'

const message = (over: Partial<ChatRoomMessage> = {}): ChatRoomMessage => ({
  id: 'm1',
  senderId: 'peer',
  kind: 'text',
  body: 'gm everyone',
  mediaUrl: null,
  mediaMeta: null,
  createdAt: '2026-11-14T10:00:00Z',
  deletedAt: null,
  deletedBy: null,
  pinnedAt: null,
  replyToId: null,
  editedAt: null,
  reactionCounts: {},
  sender: { username: 'ana', display_name: 'Ana', avatar_url: null },
  ...over
})

/** The labels of the menu items a RoomMessageMenu would show (read from its computed). */
async function menuLabels(props: Record<string, unknown>): Promise<string[]> {
  const wrapper = await mountSuspended(RoomMessageMenu, { props: { message: message(), mine: false, canModerate: false, isMain: false, moderation: true, ...props } })
  const vm = wrapper.vm as unknown as { items: { label: string }[][] }
  return vm.items.flat().map((i) => i.label)
}

describe('CommunityRoomMessageMenu', () => {
  it('lets the sender delete their own message, and nothing else', async () => {
    expect(await menuLabels({ mine: true })).toEqual(['Delete message'])
  })

  it('lets anyone else report it', async () => {
    expect(await menuLabels({})).toEqual(['Report'])
  })

  it('gives a moderator pin, mute, ban and delete', async () => {
    expect(await menuLabels({ canModerate: true })).toEqual(['Pin', 'Report', 'Mute author', 'Ban author', 'Delete message'])
  })

  it('offers no ban in Main (staff mute instead)', async () => {
    expect(await menuLabels({ canModerate: true, isMain: true })).not.toContain('Ban author')
  })

  it('offers nothing but deleting your own before moderation exists on the database', async () => {
    expect(await menuLabels({ moderation: false })).toEqual([])
    expect(await menuLabels({ moderation: false, mine: true })).toEqual(['Delete message'])
  })
})

describe('CommunityRoomPinnedBar', () => {
  const pins = [
    message({ id: 'p1', body: 'Rules: be kind', pinnedAt: '2026-11-14T10:00:00Z' }),
    message({ id: 'p2', body: 'Weekly call on Friday', pinnedAt: '2026-11-13T10:00:00Z' })
  ]

  it('shows the newest pin, steps through the rest, and jumps to one', async () => {
    const wrapper = await mountSuspended(RoomPinnedBar, { props: { pinned: pins, canModerate: false } })
    expect(wrapper.text()).toContain('Rules: be kind')
    expect(wrapper.text()).toContain('1/2')
    await wrapper.find('button[aria-label="Next pin"]').trigger('click')
    expect(wrapper.text()).toContain('Weekly call on Friday')
    await wrapper.find('button[title="Weekly call on Friday"]').trigger('click')
    expect(wrapper.emitted('jump')?.[0]).toEqual(['p2'])
    expect(wrapper.find('button[aria-label="Unpin"]').exists()).toBe(false)
  })

  it('lets a moderator unpin', async () => {
    const wrapper = await mountSuspended(RoomPinnedBar, { props: { pinned: pins, canModerate: true } })
    await wrapper.find('button[aria-label="Unpin"]').trigger('click')
    expect(wrapper.emitted('unpin')?.[0]).toEqual(['p1'])
  })

  it('is absent with nothing pinned', async () => {
    const wrapper = await mountSuspended(RoomPinnedBar, { props: { pinned: [], canModerate: true } })
    expect(wrapper.find('[data-testid="room-pinned-bar"]').exists()).toBe(false)
  })
})

// ---- The members panel: actions by rank ---------------------------------------------------
const members = vi.hoisted(() => ({ list: null as unknown as { value: unknown[] } }))
vi.mock('~/composables/community/useChatRoomMembers', async () => {
  const vue = await import('vue')
  members.list = vue.ref([])
  return {
    useChatRoomMembers: () => ({
      members: members.list,
      loading: vue.ref(false),
      load: vi.fn(async () => {}),
      addMember: vi.fn(async () => ({})),
      leave: vi.fn(async () => {})
    })
  }
})
mockNuxtImport('useAuth', () => () => ({ userId: ref('me') }))
vi.mock('~/composables/community/useCommunityFriends', () => ({
  useCommunityFriends: () => ({ friends: ref([]), loadFriends: vi.fn(async () => {}) })
}))

const member = (profileId: string, role: 'owner' | 'moderator' | 'member', name: string) => ({
  profileId, role, joinedAt: '2026-11-01T00:00:00Z', profile: { username: name.toLowerCase(), display_name: name, avatar_url: null }
})

describe('CommunityChatRoomMembersPanel', () => {
  beforeEach(async () => {
    await import('~/composables/community/useChatRoomMembers')
    members.list.value = [member('o', 'owner', 'Olivia'), member('m', 'moderator', 'Mo'), member('a', 'member', 'Ana'), member('me', 'member', 'Me')]
  })

  async function actionsFor(viewerRole: 'owner' | 'moderator' | 'member', profileId: string): Promise<string[]> {
    const { default: Panel } = await import('~/components/community/ChatRoomMembersPanel.vue')
    const wrapper = await mountSuspended(Panel, { props: { roomId: 'r1', roomKind: 'public', viewerRole, open: false } })
    const vm = wrapper.vm as unknown as { actionsFor: (m: unknown) => { label: string }[][] }
    const target = members.list.value.find((m) => (m as { profileId: string }).profileId === profileId)
    return vm.actionsFor(target).flat().map((i) => i.label)
  }

  it('gives the owner roles, ownership and moderation over everyone else', async () => {
    expect(await actionsFor('owner', 'm')).toEqual(['Remove moderator', 'Make owner', 'Mute', 'Remove from room', 'Ban'])
    expect(await actionsFor('owner', 'a')).toEqual(['Make moderator', 'Make owner', 'Mute', 'Remove from room', 'Ban'])
  })

  it('lets a moderator act on members only — never on the owner or another moderator', async () => {
    expect(await actionsFor('moderator', 'a')).toEqual(['Mute', 'Remove from room', 'Ban'])
    expect(await actionsFor('moderator', 'o')).toEqual([])
  })

  it('gives a member nothing over anyone, and nobody anything over themself', async () => {
    expect(await actionsFor('member', 'a')).toEqual([])
    expect(await actionsFor('owner', 'me')).toEqual([])
  })
})
