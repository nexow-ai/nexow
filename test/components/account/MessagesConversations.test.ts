// The DM inbox list. What it promises: a first load shows a spinner rather than
// an empty-state lie, an empty inbox says how to start one, and every row is
// readable at a glance — who it is (with the fallbacks a half-filled profile
// needs), what was said last ("You: …" when the viewer sent it), when, whether
// they are online, and how many messages are still unread. Rows do not open
// threads themselves: they emit the peer and the Messages tab resolves it.
//
// The data layers are seams here (each has its own suite); presence and the
// unread map are injected so this suite can pin every row state.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MessagesConversations from '~/components/account/MessagesConversations.vue'
import type { Conversation } from '~/composables/community/useDirectConversations'

const conversations = ref<Conversation[]>([])
const loading = ref(false)
vi.mock('~/composables/community/useDirectConversations', () => ({
  useDirectConversations: () => ({ conversations, loading, load: vi.fn(), startRealtime: vi.fn(), stopRealtime: vi.fn() })
}))

const unreadByPeer = ref<Record<string, number>>({})
vi.mock('~/composables/community/useCommunityFriends', () => ({
  canDm: (p: { followsViewer: boolean }) => p.followsViewer,
  useCommunityFriends: () => ({ unreadByPeer })
}))

const onlineIds = ref<string[]>([])
vi.mock('~/composables/community/useDmPresence', () => ({
  useDmPresence: () => ({ isOnline: (id: string) => onlineIds.value.includes(id) })
}))

function conversation(over: Partial<Conversation> = {}): Conversation {
  return {
    id: 'c1',
    peer: { id: 'peer-1', username: 'ada', display_name: 'Ada Lovelace', avatar_url: null },
    lastMessageBody: 'hello there',
    lastMessageAt: new Date().toISOString(),
    lastMessageMine: false,
    ...over
  }
}

beforeEach(() => {
  conversations.value = []
  loading.value = false
  unreadByPeer.value = {}
  onlineIds.value = []
})

describe('AccountMessagesConversations', () => {
  it('shows a spinner on the first load instead of claiming the inbox is empty', async () => {
    loading.value = true
    const wrapper = await mountSuspended(MessagesConversations)
    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('No conversations yet')
  })

  it('tells an empty inbox where conversations come from', async () => {
    const wrapper = await mountSuspended(MessagesConversations)
    expect(wrapper.text()).toContain('No conversations yet')
    expect(wrapper.text()).toContain('Open Friends, Followers or Following to start a chat.')
    expect(wrapper.findAll('button')).toHaveLength(0)
  })

  it('keeps rendering the list while a refresh is in flight', async () => {
    loading.value = true
    conversations.value = [conversation()]
    const wrapper = await mountSuspended(MessagesConversations)
    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Ada Lovelace')
  })

  it('names a peer by display name, then username, then a placeholder', async () => {
    conversations.value = [
      conversation({ id: 'c1' }),
      conversation({ id: 'c2', peer: { id: 'p2', username: 'grace', display_name: null, avatar_url: null } }),
      conversation({ id: 'c3', peer: { id: 'p3', username: null, display_name: null, avatar_url: null } })
    ]
    const wrapper = await mountSuspended(MessagesConversations)
    const rows = wrapper.findAll('li')
    expect(rows).toHaveLength(3)
    expect(rows[0]!.text()).toContain('Ada Lovelace')
    expect(rows[1]!.text()).toContain('grace')
    expect(rows[2]!.text()).toContain('Unnamed')
  })

  it('names a widget sent privately instead of showing its raw link', async () => {
    conversations.value = [
      conversation({ id: 'c1', lastMessageBody: 'Revenue monitor\nhttps://x.nexow.ai/ws/11111111-2222-4333-8444-555555555555' }),
      conversation({ id: 'c2', lastMessageMine: true, lastMessageBody: 'https://x.nexow.ai/ws/11111111-2222-4333-8444-555555555555' })
    ]
    const wrapper = await mountSuspended(MessagesConversations)
    const rows = wrapper.findAll('li')
    expect(rows[0]!.text()).toContain('Widget: Revenue monitor')
    expect(rows[0]!.text()).not.toContain('/ws/')
    expect(rows[1]!.text()).toContain('You: Widget: Shared widget')
  })

  it('marks the viewer own last message, collapses whitespace and admits an empty thread', async () => {
    conversations.value = [
      conversation({ id: 'c1', lastMessageMine: true, lastMessageBody: 'on my way' }),
      conversation({ id: 'c2', lastMessageBody: '  multi\n  line  ' }),
      conversation({ id: 'c3', lastMessageBody: null })
    ]
    const wrapper = await mountSuspended(MessagesConversations)
    const rows = wrapper.findAll('li')
    expect(rows[0]!.text()).toContain('You: on my way')
    expect(rows[1]!.text()).toContain('multi line')
    expect(rows[1]!.text()).not.toContain('You:')
    expect(rows[2]!.text()).toContain('No messages yet')
  })

  it('badges unread rows with the count and accents them', async () => {
    conversations.value = [
      conversation({ id: 'c1' }),
      conversation({ id: 'c2', peer: { id: 'peer-2', username: 'grace', display_name: 'Grace', avatar_url: null } })
    ]
    unreadByPeer.value = { 'peer-2': 3 }
    const wrapper = await mountSuspended(MessagesConversations)
    const buttons = wrapper.findAll('button')
    expect(buttons[0]!.classes()).toContain('border-l-transparent')
    expect(buttons[1]!.classes()).toContain('border-l-primary')
    expect(buttons[1]!.text()).toContain('3')
    // The read row carries no pill at all, so "3" can only be the unread one.
    expect(buttons[0]!.text()).not.toContain('3')
  })

  it('shows the live online dot only for peers presence reports', async () => {
    conversations.value = [
      conversation({ id: 'c1' }),
      conversation({ id: 'c2', peer: { id: 'peer-2', username: 'grace', display_name: 'Grace', avatar_url: null } })
    ]
    onlineIds.value = ['peer-2']
    const wrapper = await mountSuspended(MessagesConversations)
    const rows = wrapper.findAll('li')
    expect(rows[0]!.find('.dm-online-dot').exists()).toBe(false)
    expect(rows[1]!.find('.dm-online-dot').exists()).toBe(true)
    expect(rows[1]!.find('.dm-online-ring').exists()).toBe(true)
  })

  it('emits the peer when a row is opened, leaving the thread to the tab above', async () => {
    conversations.value = [conversation()]
    const wrapper = await mountSuspended(MessagesConversations)
    await wrapper.find('button').trigger('click')
    const opened = wrapper.emitted('open')
    expect(opened).toHaveLength(1)
    expect(opened![0]![0]).toMatchObject({ id: 'peer-1', username: 'ada' })
  })
})
