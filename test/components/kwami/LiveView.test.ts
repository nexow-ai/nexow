// The Kwami tab's live view: Kwami's conversation as a 3D tree. The scene itself needs WebGL,
// which this DOM doesn't really have; what is tested is that it reads
// KWAMI's thread (falling back to the one on screen), labels every turn and action, and says
// what to do when there is nothing yet.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import LiveView from '~/components/kwami/LiveView.vue'
import type { CopilotMessage } from '~/copilot/copilotTypes'

const state = vi.hoisted(() => ({
  kwamiThread: null as string | null,
  lastThread: null as string | null,
  activeId: null as string | null,
  threads: {} as Record<string, unknown[]>
}))

mockNuxtImport('useKwamiVoice', () => () => ({
  conversationId: computed(() => state.kwamiThread),
  lastConversationId: computed(() => state.lastThread)
}))
mockNuxtImport('useCopilot', () => () => ({
  activeId: ref(state.activeId),
  conversations: ref(Object.entries(state.threads).map(([id, messages]) => ({ id, messages }))),
  sessionFor: async () => ({}),
  messagesOf: (id: string) => state.threads[id] ?? []
}))

const thread: CopilotMessage[] = [
  { id: 'u1', role: 'user', via: 'voice', parts: [{ type: 'text', text: 'Open my BTC screen' }] },
  {
    id: 'a1',
    role: 'assistant',
    status: 'done',
    events: [
      { id: 't1', type: 'tool', useId: 'x', name: 'open_screen', kind: 'app', title: 'app.open', status: 'done', startedAt: 1 },
      { id: 'txt', type: 'text', text: 'Done — BTC is open.' }
    ]
  }
]

beforeEach(() => {
  state.kwamiThread = null
  state.activeId = null
  state.lastThread = null
  state.threads = {}
})

describe('KwamiLiveView', () => {
  it('labels every turn and every action of Kwami\'s thread', async () => {
    state.kwamiThread = 'k1'
    state.threads = { k1: thread, other: [] }
    const wrapper = await mountSuspended(LiveView)
    await flushPromises()
    // The newest exchange is open: its question, answer and action each get a label.
    const labels = wrapper.findAll('.kwami-live-label').map((l) => l.text())
    expect(labels).toEqual(['Open my BTC screen', 'Done — BTC is open.', 'app.open'])
    expect(wrapper.find('[data-testid="kwami-live-rail"]').exists()).toBe(false)
  })

  it('falls back to the thread on screen before Kwami has one', async () => {
    state.activeId = 'screen'
    state.threads = { screen: thread }
    const wrapper = await mountSuspended(LiveView)
    expect(wrapper.findAll('.kwami-live-label')).toHaveLength(3)
  })

  it('keeps showing the thread Kwami last talked in after a New chat opens on screen', async () => {
    state.lastThread = 'k1'
    state.activeId = 'fresh'
    state.threads = { k1: thread, fresh: [] }
    const wrapper = await mountSuspended(LiveView)
    expect(wrapper.findAll('.kwami-live-label')).toHaveLength(3)
  })

  it('finds Kwami\'s thread by its spoken turns before one was remembered', async () => {
    state.activeId = 'fresh'
    state.threads = { fresh: [], typed: [{ id: 'x', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], k1: thread }
    const wrapper = await mountSuspended(LiveView)
    expect(wrapper.findAll('.kwami-live-label')).toHaveLength(3)
  })

  it('falls back to the thread on screen when Kwami\'s last thread was deleted', async () => {
    state.lastThread = 'gone'
    state.activeId = 'screen'
    state.threads = { screen: thread }
    const wrapper = await mountSuspended(LiveView)
    expect(wrapper.findAll('.kwami-live-label')).toHaveLength(3)
  })

  it('folds older exchanges into one labelled node with an action count', async () => {
    state.kwamiThread = 'k1'
    state.threads = { k1: [...thread, { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'And ETH?' }] }] }
    const wrapper = await mountSuspended(LiveView)
    await flushPromises()
    const labels = wrapper.findAll('.kwami-live-label').map((l) => l.text())
    expect(labels).toEqual(['Open my BTC screen+1', 'And ETH?'])
    expect(wrapper.find('[data-testid="kwami-live-rail"]').exists()).toBe(true)
  })

  it('says what will appear when there is nothing yet', async () => {
    const wrapper = await mountSuspended(LiveView)
    expect(wrapper.find('.kwami-live-label').exists()).toBe(false)
    expect(wrapper.text()).toMatch(/Talk to Nexow|WebGL/)
  })
})
