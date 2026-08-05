// The Copilot History tab. The one thing it must not do is look idle while a
// conversation is still working: a turn keeps running after you navigate away
// from it, so a row showing "3m ago" for a thread that is mid-answer would read
// as finished. The running pip replaces the timestamp entirely for exactly that
// reason.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotHistoryTab from '~/components/copilot/CopilotHistoryTab.vue'

interface MockMessage {
  role: 'user' | 'assistant'
  parts?: Array<{ type: 'text', text: string }>
  events?: Array<{ type: 'text', text: string, done?: boolean }>
  createdAt?: number
}
interface Conversation {
  id: string
  title: string
  updatedAt: number
  messages: MockMessage[]
  usage?: { inputTokens: number, outputTokens: number, cacheReadTokens: number, cacheWriteTokens: number }
}

interface CopilotState {
  conversations: Ref<Conversation[]>
  activeId: Ref<string | null>
  running: Set<string>
  loadConversations: ReturnType<typeof vi.fn>
  newChat: ReturnType<typeof vi.fn>
  openConversation: ReturnType<typeof vi.fn>
  deleteConversationById: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: {
    running: new Set<string>(),
    loadConversations: vi.fn(async () => {}),
    newChat: vi.fn(),
    openConversation: vi.fn(),
    deleteConversationById: vi.fn()
  } as unknown as CopilotState
}))
state.conversations = ref<Conversation[]>([])
state.activeId = ref<string | null>(null)

mockNuxtImport('useCopilot', () => () => ({
  conversations: state.conversations,
  activeId: state.activeId,
  isRunning: (id: string) => state.running.has(id),
  loadConversations: state.loadConversations,
  newChat: state.newChat,
  openConversation: state.openConversation,
  deleteConversationById: state.deleteConversationById
}))

const MINUTE = 60_000

const conversation = (over: Partial<Conversation> = {}): Conversation => ({
  id: 'c1',
  title: 'Build me a BTC chart',
  updatedAt: Date.now() - 5 * MINUTE,
  messages: [],
  ...over
})

beforeEach(() => {
  state.conversations.value = []
  state.activeId.value = null
  state.running = new Set()
  vi.clearAllMocks()
})

const mount = () => mountSuspended(CopilotHistoryTab)
const rows = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('li')

describe('CopilotHistoryTab', () => {
  it('loads the saved conversations when it opens', async () => {
    await mount()

    expect(state.loadConversations).toHaveBeenCalled()
  })

  it('says so when there is no history yet', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('No saved conversations yet.')
    expect(rows(wrapper)).toHaveLength(0)
  })

  it('lists each conversation by title', async () => {
    state.conversations.value = [
      conversation(),
      conversation({ id: 'c2', title: 'Explain my dashboard' })
    ]
    const wrapper = await mount()

    expect(rows(wrapper)).toHaveLength(2)
    expect(wrapper.text()).toContain('Build me a BTC chart')
    expect(wrapper.text()).toContain('Explain my dashboard')
  })

  it('marks the conversation currently open in the Chat tab', async () => {
    state.conversations.value = [conversation(), conversation({ id: 'c2' })]
    state.activeId.value = 'c2'
    const wrapper = await mount()

    expect(rows(wrapper)[1]!.find('.border-primary\\/40').exists()).toBe(true)
    expect(rows(wrapper)[0]!.find('.border-primary\\/40').exists()).toBe(false)
  })

  describe('the timestamp', () => {
    it.each([
      [10_000, 'just now'],
      [5 * MINUTE, '5m ago'],
      [3 * 60 * MINUTE, '3h ago'],
      [2 * 24 * 60 * MINUTE, '2d ago']
    ])('renders %ims ago as "%s"', async (ago, expected) => {
      state.conversations.value = [conversation({ updatedAt: Date.now() - ago })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain(expected)
    })

    // A clock skew between devices can put an update marginally in the future;
    // "-1m ago" reads as a bug.
    it('never renders a negative age', async () => {
      state.conversations.value = [conversation({ updatedAt: Date.now() + 60_000 })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('just now')
      expect(wrapper.text()).not.toContain('-')
    })
  })

  // A turn keeps running after you leave it; a timestamp on a live thread would
  // read as finished.
  describe('a conversation that is still working', () => {
    it('shows a live pip instead of an age', async () => {
      state.conversations.value = [conversation()]
      state.running = new Set(['c1'])
      const wrapper = await mount()

      expect(wrapper.text()).toContain('running')
      expect(wrapper.text()).not.toContain('5m ago')
      expect(wrapper.find('.animate-ping').exists()).toBe(true)
    })

    it('marks only the conversations that are actually running', async () => {
      state.conversations.value = [conversation(), conversation({ id: 'c2' })]
      state.running = new Set(['c2'])
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.text()).not.toContain('running')
      expect(rows(wrapper)[1]!.text()).toContain('running')
    })
  })

  describe('the actions', () => {
    it('starts a fresh thread', async () => {
      const wrapper = await mount()
      await wrapper.findAll('button').find(b => b.text().includes('New chat'))!.trigger('click')

      expect(state.newChat).toHaveBeenCalled()
    })

    it('reopens a conversation in the Chat tab', async () => {
      state.conversations.value = [conversation({ id: 'c7' })]
      const wrapper = await mount()
      await rows(wrapper)[0]!.findAll('button')[0]!.trigger('click')

      expect(state.openConversation).toHaveBeenCalledWith('c7')
    })

    // Deleting must not also open the thread being deleted.
    it('deletes a conversation without opening it', async () => {
      state.conversations.value = [conversation({ id: 'c7' })]
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Delete conversation"]').trigger('click')

      expect(state.deleteConversationById).toHaveBeenCalledWith('c7')
      expect(state.openConversation).not.toHaveBeenCalled()
    })
  })
})
