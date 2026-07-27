// The open-conversation strip above the transcript: one tab per open thread, a live
// pulse on the ones still streaming, and a close that never deletes the conversation.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotThreadTabs from '~/components/copilot/ThreadTabs.vue'

const tabs = ref<Array<{ id: string, title: string, running: boolean, active: boolean }>>([])

const api = vi.hoisted(() => ({
  openConversation: vi.fn(),
  closeThreadTab: vi.fn(),
  newChat: vi.fn()
}))

vi.mock('~/composables/copilot/useCopilot', () => ({
  useCopilot: () => ({ tabs, ...api })
}))

const stubs = {
  UIcon: true,
  UTooltip: { template: '<div><slot /></div>' }
}

const mount = () => mountSuspended(CopilotThreadTabs, { global: { stubs } })

const tab = (over: Partial<{ id: string, title: string, running: boolean, active: boolean }> = {}) => ({
  id: 't1',
  title: 'Market research',
  running: false,
  active: false,
  ...over
})

beforeEach(() => {
  tabs.value = []
  api.openConversation.mockClear()
  api.closeThreadTab.mockClear()
  api.newChat.mockClear()
})

describe('CopilotThreadTabs', () => {
  it('renders nothing until a thread is open', async () => {
    expect((await mount()).find('nav').exists()).toBe(false)
  })

  it('lists every open thread by title', async () => {
    tabs.value = [tab({ id: 'a', title: 'Alpha', active: true }), tab({ id: 'b', title: 'Beta' })]
    const wrapper = await mount()
    expect(wrapper.findAll('.copilot-tab-label').map((n) => n.text())).toEqual(['Alpha', 'Beta'])
  })

  it('marks the thread on screen as the current tab', async () => {
    tabs.value = [tab({ id: 'a', active: false }), tab({ id: 'b', active: true })]
    const wrapper = await mount()
    const flags = wrapper.findAll('.copilot-tab').map((n) => n.attributes('data-active'))
    expect(flags).toEqual(['false', 'true'])
  })

  it('switches to a thread when its tab is clicked', async () => {
    tabs.value = [tab({ id: 'a', active: true }), tab({ id: 'b' })]
    const wrapper = await mount()
    await wrapper.findAll('.copilot-tab-open')[1]!.trigger('click')
    expect(api.openConversation).toHaveBeenCalledWith('b')
  })

  it('closes a tab from its own button without switching to it', async () => {
    tabs.value = [tab({ id: 'a', active: true }), tab({ id: 'b' })]
    const wrapper = await mount()
    await wrapper.findAll('.copilot-tab-close')[1]!.trigger('click')
    expect(api.closeThreadTab).toHaveBeenCalledWith('b')
    // .stop on the close button — clicking it must not also open the thread.
    expect(api.openConversation).not.toHaveBeenCalled()
  })

  it('closes a tab on middle-click', async () => {
    tabs.value = [tab({ id: 'a', active: true })]
    const wrapper = await mount()
    await wrapper.find('.copilot-tab-open').trigger('auxclick', { button: 1 })
    expect(api.closeThreadTab).toHaveBeenCalledWith('a')
  })

  // A backgrounded conversation is still working; the pulse is how the strip says so.
  it('pulses only the threads with a turn in flight', async () => {
    tabs.value = [tab({ id: 'a', running: true }), tab({ id: 'b', running: false })]
    const wrapper = await mount()
    const pulses = wrapper.findAll('.copilot-tab').map((n) => n.find('.animate-ping').exists())
    expect(pulses).toEqual([true, false])
  })

  it('starts a new thread from the + button', async () => {
    tabs.value = [tab({ id: 'a', active: true })]
    const wrapper = await mount()
    await wrapper.find('.copilot-tab-add').trigger('click')
    expect(api.newChat).toHaveBeenCalled()
  })
})
