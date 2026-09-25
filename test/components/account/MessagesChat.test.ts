// The 1:1 DM thread. Opening it from Contacts (or any Message button) has to
// land the caret in the composer — otherwise the dock popup opens on the
// thread and still takes a second click to type.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import MessagesChat from '~/components/account/MessagesChat.vue'
import type { RelationPerson } from '~/composables/community/useCommunityFriends'

const peer: RelationPerson = {
  id: 'p1',
  username: 'ada',
  display_name: 'Ada Lovelace',
  avatar_url: null,
  followedByViewer: true,
  followsViewer: true
}

mockNuxtImport('useAuth', () => () => ({
  userId: ref('viewer-1')
}))
vi.mock('~/composables/community/useCommunityFriends', () => ({
  canDm: (person: { followsViewer: boolean }) => person.followsViewer,
  useCommunityFriends: () => ({})
}))
mockNuxtImport('useDmPresence', () => () => ({
  isOnline: () => false
}))
const thread = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>
}))
mockNuxtImport('useCommunityMessages', () => () => ({
  messages: ref(thread.rows),
  reactions: ref({}),
  loading: ref(false),
  loadingMore: ref(false),
  hasMore: ref(false),
  sending: ref(false),
  peerTyping: ref(false),
  loadFor: vi.fn(async () => {}),
  loadOlder: vi.fn(async () => {}),
  send: vi.fn(async () => ({})),
  toggleReaction: vi.fn(async () => {}),
  notifyTyping: vi.fn(),
  startRealtime: vi.fn(),
  stopRealtime: vi.fn()
}))
mockNuxtImport('useChatScroll', () => () => ({
  el: ref(null),
  atBottom: ref(true),
  onScroll: vi.fn(),
  scrollToBottom: vi.fn(),
  follow: vi.fn(),
  prepend: vi.fn()
}))

const stubs = {
  AccountMessagesEmojiTrigger: true
}

beforeEach(() => {
  vi.clearAllMocks()
  thread.rows = []
})

describe('AccountMessagesChat', () => {
  it('focuses the composer when the thread opens', async () => {
    const wrapper = await mountSuspended(MessagesChat, {
      props: { peer },
      attachTo: document.body,
      global: { stubs }
    })

    const textarea = wrapper.find('textarea')
    expect(textarea.exists()).toBe(true)
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(textarea.element)
    })
  })

  it('opens the message menu without opening the reaction picker beside it', async () => {
    thread.rows = [{
      id: 'm1',
      conversation_id: 'c1',
      sender_id: 'viewer-1',
      recipient_id: 'p1',
      body: 'hello',
      read_at: null,
      created_at: new Date().toISOString()
    }]
    const wrapper = await mountSuspended(MessagesChat, {
      props: { peer },
      global: { stubs: { ...stubs, AccountMessagesEmojiPicker: { props: ['open'], template: '<div class="picker" :data-open="open"><slot /></div>' } } }
    })
    const menu = wrapper.getComponent({ name: 'UDropdownMenu' })
    menu.vm.$emit('update:open', true)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.picker').attributes('data-open')).toBe('false')
  })
})
