// Account → Messages: the DM home. It consumes the shared stores and ROUTES —
// which is where its two real behaviours live:
//
//   * OPENING FROM THE INBOX has to resolve the bare peer profile into a full
//     relation, because the follow flags are what decide whether the viewer may
//     still send. Falling back to a no-follow relation makes the thread
//     read-only, which is the safe direction; guessing the other way would offer
//     a send that the server refuses.
//   * A "Message" BUTTON ELSEWHERE awaits the relation lists first, for exactly
//     the same reason — otherwise the chat opens read-only for someone the
//     viewer actually follows.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import MessagesTab from '~/components/account/MessagesTab.vue'
import type { RelationPerson } from '~/composables/community/useCommunityFriends'

interface DmState {
  friends: Ref<RelationPerson[]>
  followers: Ref<RelationPerson[]>
  following: Ref<RelationPerson[]>
  chatRequest: Ref<{ peer: { id: string, username: string } } | null>
  groupRequest: Ref<{ groupId: string, nonce: number } | null>
  groups: Ref<Array<{ id: string, title: string }>>
  loadGroups: ReturnType<typeof vi.fn>
  loadAll: ReturnType<typeof vi.fn>
  loadUnread: ReturnType<typeof vi.fn>
  markPeerRead: ReturnType<typeof vi.fn>
  loadConversations: ReturnType<typeof vi.fn>
  startRealtime: ReturnType<typeof vi.fn>
  stopRealtime: ReturnType<typeof vi.fn>
  presenceStart: ReturnType<typeof vi.fn>
  presenceStop: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: {
    loadAll: vi.fn(async () => {}),
    loadUnread: vi.fn(async () => {}),
    markPeerRead: vi.fn(),
    loadConversations: vi.fn(async () => {}),
    startRealtime: vi.fn(),
    presenceStart: vi.fn(),
    presenceStop: vi.fn(),
    stopRealtime: vi.fn(),
    loadGroups: vi.fn(async () => {})
  } as unknown as DmState
}))
state.friends = ref<RelationPerson[]>([])
state.followers = ref<RelationPerson[]>([])
state.following = ref<RelationPerson[]>([])
state.chatRequest = ref<{ peer: { id: string, username: string } } | null>(null)
state.groupRequest = ref<{ groupId: string, nonce: number } | null>(null)
state.groups = ref<Array<{ id: string, title: string }>>([])

mockNuxtImport('useCommunityFriends', () => () => ({
  friends: state.friends,
  followers: state.followers,
  following: state.following,
  loadAll: state.loadAll,
  loadUnread: state.loadUnread,
  markPeerRead: state.markPeerRead,
  totalUnread: ref(0)
}))
mockNuxtImport('useCommunityNotifications', () => () => ({ items: ref([]) }))
mockNuxtImport('useConnectionRequests', () => () => ({ incomingCount: ref(0) }))
mockNuxtImport('useAuth', () => () => ({ isAuthenticated: ref(true) }))
const invites = vi.hoisted(() => ({ ids: [] as string[], loadIncoming: vi.fn(async () => {}) }))
mockNuxtImport('useWidgetShareInvites', () => () => ({
  incomingIds: ref(invites.ids),
  unseenCount: ref(invites.ids.length),
  arrival: ref(null),
  loadIncoming: invites.loadIncoming
}))
mockNuxtImport('useConnectionRequestsLive', () => () => {})
vi.mock('~/composables/community/useDirectConversations', () => ({
  useDirectConversations: () => ({ load: state.loadConversations, startRealtime: state.startRealtime, stopRealtime: state.stopRealtime })
}))
mockNuxtImport('useMessagesPopup', () => () => ({ chatRequest: state.chatRequest, groupRequest: state.groupRequest }))
vi.mock('~/composables/community/useDmPresence', () => ({
  useDmPresence: () => ({ start: state.presenceStart, stop: state.presenceStop })
}))
vi.mock('~/composables/community/useDmGroups', () => ({
  useDmGroups: () => ({ groups: state.groups, load: state.loadGroups })
}))

const person = (over: Partial<RelationPerson> = {}): RelationPerson => ({
  id: 'p1',
  username: 'bob',
  display_name: 'Bob',
  avatar_url: null,
  followedByViewer: true,
  followsViewer: true,
  ...over
}) as RelationPerson

const STUBS = {
  AccountMessagesChat: true,
  AccountMessagesGroupChat: true,
  AccountMessagesRelations: true,
  AccountMessagesGroupList: true,
  AccountMessagesConversations: true,
  CommunityYouInbox: true,
  CommunityConnectionRequests: true,
  CommunitySavedLinksGrid: true,
  CollabWidgetDataInbox: true,
  ShareWidgetInviteNotification: true,
  AccountNoticesTab: true
}

beforeEach(() => {
  state.friends.value = []
  state.followers.value = []
  state.following.value = []
  state.chatRequest.value = null
  state.groupRequest.value = null
  state.groups.value = []
  localStorage.clear()
  vi.clearAllMocks()
})

const mount = () => mountSuspended(MessagesTab, { global: { stubs: STUBS } })

const chat = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'AccountMessagesChat' })
const relations = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'AccountMessagesRelations' })
const inbox = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'AccountMessagesConversations' })
const tabs = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'UiSegmentedControl' })

async function pickTab(w: Awaited<ReturnType<typeof mount>>, value: string) {
  tabs(w).vm.$emit('update:modelValue', value)
  await w.vm.$nextTick()
}

describe('MessagesTab', () => {
  describe('the sub-views', () => {
    it('opens on the inbox', async () => {
      const wrapper = await mount()

      expect(tabs(wrapper).props('modelValue')).toBe('conversations')
      expect(inbox(wrapper).exists()).toBe(true)
      expect(wrapper.findComponent({ name: 'AccountMessagesGroupList' }).exists()).toBe(true)
    })

    it.each(['friends', 'followers', 'following'])('shows the %s relation list', async (kind) => {
      const wrapper = await mount()
      await pickTab(wrapper, kind)

      expect(relations(wrapper).props('kind')).toBe(kind)
      expect(inbox(wrapper).exists()).toBe(false)
    })

    // Blocked is a mode, not a fifth tab — the sub-tabs stay visible but inert
    // so it is obvious where you are and how to get back.
    it('takes over with the blocked list, dimming the sub-tabs', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Blocked"]').trigger('click')

      expect(relations(wrapper).props('kind')).toBe('blocked')
      expect(wrapper.find('.pointer-events-none').exists()).toBe(true)
    })

    it('leaves the blocked list again', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Blocked"]').trigger('click')
      await wrapper.find('button[aria-label="Blocked"]').trigger('click')

      expect(inbox(wrapper).exists()).toBe(true)
    })
  })

  describe('opening a thread', () => {
    // The bare inbox peer has no follow flags; the relation lists do, and they
    // decide whether the composer is live.
    it('resolves an inbox peer into the full relation it knows about', async () => {
      state.friends.value = [person({ id: 'p1', followedByViewer: true, followsViewer: true })]
      const wrapper = await mount()

      inbox(wrapper).vm.$emit('open', { id: 'p1', username: 'bob' })
      await wrapper.vm.$nextTick()

      expect(chat(wrapper).props('peer')).toMatchObject({ id: 'p1', followedByViewer: true })
    })

    // Read-only is the safe direction: offering a send the server will refuse is
    // worse than a thread the user has to follow to reply in.
    it('falls back to a read-only relation for a stranger', async () => {
      const wrapper = await mount()

      inbox(wrapper).vm.$emit('open', { id: 'unknown', username: 'nobody' })
      await wrapper.vm.$nextTick()

      expect(chat(wrapper).props('peer')).toMatchObject({
        id: 'unknown',
        followedByViewer: false,
        followsViewer: false
      })
    })

    it('looks through every relation list, not just friends', async () => {
      state.following.value = [person({ id: 'p9', followedByViewer: true, followsViewer: false })]
      const wrapper = await mount()

      inbox(wrapper).vm.$emit('open', { id: 'p9', username: 'x' })
      await wrapper.vm.$nextTick()

      expect(chat(wrapper).props('peer')).toMatchObject({ followedByViewer: true })
    })

    // Opening a thread is reading it; leaving the badge lit would make the tab
    // chip permanently wrong.
    it('marks the peer read as it opens', async () => {
      const wrapper = await mount()

      inbox(wrapper).vm.$emit('open', { id: 'p1', username: 'bob' })
      expect(state.markPeerRead).toHaveBeenCalledWith('p1')
    })

    it('takes over the whole surface, hiding the sub-tabs', async () => {
      const wrapper = await mount()

      inbox(wrapper).vm.$emit('open', { id: 'p1', username: 'bob' })
      await wrapper.vm.$nextTick()

      expect(chat(wrapper).exists()).toBe(true)
      expect(tabs(wrapper).exists()).toBe(false)
    })

    // Coming back has to refresh both the unread chip and the inbox order, or
    // the thread just read still looks unread.
    it('refreshes the unread count and the inbox on the way back', async () => {
      const wrapper = await mount()
      inbox(wrapper).vm.$emit('open', { id: 'p1', username: 'bob' })
      await wrapper.vm.$nextTick()

      chat(wrapper).vm.$emit('back')
      await wrapper.vm.$nextTick()

      expect(state.loadUnread).toHaveBeenCalled()
      expect(state.loadConversations).toHaveBeenCalled()
      expect(chat(wrapper).exists()).toBe(false)
    })
  })

  describe('a group thread', () => {
    it('opens over the lists', async () => {
      const wrapper = await mount()

      wrapper.findComponent({ name: 'AccountMessagesGroupList' }).vm.$emit('open', { id: 'g1' })
      await wrapper.vm.$nextTick()

      expect(wrapper.findComponent({ name: 'AccountMessagesGroupChat' }).props('group')).toMatchObject({ id: 'g1' })
    })

    // The two thread views are mutually exclusive: each takes the whole surface,
    // so two open at once would stack them.
    it('never shows a group thread and a 1:1 at the same time', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'AccountMessagesGroupList' }).vm.$emit('open', { id: 'g1' })
      await wrapper.vm.$nextTick()

      expect(wrapper.findComponent({ name: 'AccountMessagesGroupChat' }).exists()).toBe(true)
      expect(chat(wrapper).exists()).toBe(false)
      expect(tabs(wrapper).exists()).toBe(false)
    })

    it('goes back to the lists', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'AccountMessagesGroupList' }).vm.$emit('open', { id: 'g1' })
      await wrapper.vm.$nextTick()

      wrapper.findComponent({ name: 'AccountMessagesGroupChat' }).vm.$emit('back')
      await wrapper.vm.$nextTick()

      expect(inbox(wrapper).exists()).toBe(true)
    })
  })

  // A "Message" button on a profile hero asks for a specific person. Opening
  // before the relations land would show a read-only thread for someone the
  // viewer follows.
  describe('a chat requested from elsewhere', () => {
    it('awaits the relation lists before opening', async () => {
      state.friends.value = [person({ id: 'p1', followedByViewer: true })]
      const wrapper = await mount()

      state.chatRequest.value = { peer: { id: 'p1', username: 'bob' } }
      await vi.waitFor(() => expect(state.loadAll).toHaveBeenCalled())
      await vi.waitFor(() => expect(chat(wrapper).exists()).toBe(true))

      expect(chat(wrapper).props('peer')).toMatchObject({ followedByViewer: true })
    })

    it('ignores an empty request', async () => {
      const wrapper = await mount()

      expect(state.loadAll).not.toHaveBeenCalled()
      expect(chat(wrapper).exists()).toBe(false)
    })
  })

  // The Copilot opening a group chat by name (messages op:"open" group:"…").
  describe('a group requested from elsewhere', () => {
    it('loads the groups when the requested one is not known yet, then opens it', async () => {
      state.loadGroups.mockImplementation(async () => { state.groups.value = [{ id: 'g7', title: 'Desk' }] })
      const wrapper = await mount()

      state.groupRequest.value = { groupId: 'g7', nonce: 1 }
      await vi.waitFor(() => expect(state.loadGroups).toHaveBeenCalled())
      await vi.waitFor(() => expect(wrapper.findComponent({ name: 'AccountMessagesGroupChat' }).exists()).toBe(true))
      expect(wrapper.findComponent({ name: 'AccountMessagesGroupChat' }).props('group')).toMatchObject({ id: 'g7' })
      expect(chat(wrapper).exists()).toBe(false)
    })

    it('does nothing for a group the viewer is not in', async () => {
      const wrapper = await mount()
      state.groupRequest.value = { groupId: 'nope', nonce: 2 }
      await vi.waitFor(() => expect(state.loadGroups).toHaveBeenCalled())
      expect(wrapper.findComponent({ name: 'AccountMessagesGroupChat' }).exists()).toBe(false)
    })
  })

  describe('the terminal skin', () => {
    it('is on by default and reaches the whole surface', async () => {
      const wrapper = await mount()

      expect(wrapper.find('.dm-crt').exists()).toBe(true)
    })

    it('toggles off', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Terminal skin"]').trigger('click')

      expect(wrapper.find('.dm-crt').exists()).toBe(false)
    })

    // It is a preference, not session state — the persistence itself belongs to
    // usePersistedBooleanState, which has its own suite; what matters here is
    // that the toggle is wired to a persisted key rather than a local ref.
    it('reads its initial value from the persisted preference', async () => {
      localStorage.setItem('nexow-dm-crt', 'false')
      const wrapper = await mount()

      expect(wrapper.find('.dm-crt').exists()).toBe(false)
    })

    // The skin is one setting for the whole surface: an open thread must not
    // render un-skinned while the lists behind it are skinned.
    it('passes the same skin down to an open thread', async () => {
      const wrapper = await mount()
      const skinned = wrapper.find('.dm-crt').exists()

      inbox(wrapper).vm.$emit('open', { id: 'p1', username: 'bob' })
      await wrapper.vm.$nextTick()

      expect(chat(wrapper).props('crt')).toBe(skinned)
    })
  })
})

describe('MessagesTab — hub mode (Community → Inbox)', () => {
  const mountHub = () => mountSuspended(MessagesTab, { props: { hub: true }, global: { stubs: STUBS } })
  const levels = (w: Awaited<ReturnType<typeof mountHub>>) => w.findAllComponents({ name: 'UiSegmentedControl' })

  it('groups everything into four sections instead of eight flat tabs', async () => {
    const wrapper = await mountHub()
    const items = levels(wrapper)[0]!.props('items') as Array<{ value: string }>
    expect(items.map((i) => i.value)).toEqual(['conversations', 'people', 'activity', 'saved'])
    expect(inbox(wrapper).exists()).toBe(true)
  })

  it('People opens a second level with the three relation lists', async () => {
    const wrapper = await mountHub()
    levels(wrapper)[0]!.vm.$emit('update:modelValue', 'people')
    await wrapper.vm.$nextTick()
    expect(relations(wrapper).props('kind')).toBe('friends')
    levels(wrapper)[1]!.vm.$emit('update:modelValue', 'followers')
    await wrapper.vm.$nextTick()
    expect(relations(wrapper).props('kind')).toBe('followers')
  })

  it('Activity offers notifications, requests and notices', async () => {
    const wrapper = await mountHub()
    levels(wrapper)[0]!.vm.$emit('update:modelValue', 'activity')
    await wrapper.vm.$nextTick()
    const items = levels(wrapper)[1]!.props('items') as Array<{ value: string }>
    expect(items.map((i) => i.value)).toEqual(['notifications', 'requests', 'notices'])
    expect(wrapper.findComponent({ name: 'CommunityYouInbox' }).exists()).toBe(true)
  })

  it('leads the notifications with the pending widget invitations, re-read on open', async () => {
    invites.ids.splice(0, invites.ids.length, 's1', 's2')
    invites.loadIncoming.mockClear()
    try {
      const wrapper = await mountHub()
      // Unseen invitations light the Activity section.
      const sections = levels(wrapper)[0]!.props('items') as Array<{ value: string, chip?: { show: boolean } }>
      expect(sections.find((i) => i.value === 'activity')!.chip!.show).toBe(true)
      levels(wrapper)[0]!.vm.$emit('update:modelValue', 'activity')
      await wrapper.vm.$nextTick()
      expect(invites.loadIncoming).toHaveBeenCalled()
      const rows = wrapper.findAllComponents({ name: 'ShareWidgetInviteNotification' })
      expect(rows.map((r) => r.props('shareId'))).toEqual(['s1', 's2'])
    } finally {
      invites.ids.splice(0)
    }
  })

  it('wires the DM singletons itself, since no dock popup is open to do it', async () => {
    await mountHub()
    expect(state.loadAll).toHaveBeenCalled()
    expect(state.loadConversations).toHaveBeenCalled()
    expect(state.startRealtime).toHaveBeenCalled()
    expect(state.presenceStart).toHaveBeenCalled()
  })

  it('flat mode (the dock popup) is unchanged: no second level', async () => {
    const wrapper = await mount()
    expect(levels(wrapper)).toHaveLength(1)
  })
})
