import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotPanel from '~/components/copilot/CopilotPanel.vue'
import { useCopilotPanel } from '~/composables/ui-chrome/useCopilotPanel'

const stubs = {
  CopilotChatTab: { template: '<div data-testid="chat-tab" />' },
  CopilotHistoryTab: { template: '<div data-testid="history-tab" />' },
  CopilotPlaceholderTab: {
    props: ['icon', 'titleKey', 'bodyKey'],
    template: '<div data-testid="placeholder-tab" :data-title-key="titleKey" />'
  }
}

describe('CopilotPanel', () => {
  const tabButton = (wrapper: Awaited<ReturnType<typeof mountSuspended>>, label: string) =>
    wrapper.find(`button[aria-label="${label}"]`)

  it('renders the Chat, History and Prompts tabs with Chat active by default', async () => {
    const { copilotOpen, copilotTab } = useCopilotPanel()
    copilotOpen.value = true
    copilotTab.value = 'chat'

    const wrapper = await mountSuspended(CopilotPanel, { global: { stubs } })
    expect(tabButton(wrapper, 'Chat').exists()).toBe(true)
    expect(tabButton(wrapper, 'History').exists()).toBe(true)
    expect(tabButton(wrapper, 'Prompts').exists()).toBe(true)
    expect(wrapper.find('[data-testid="chat-tab"]').exists()).toBe(true)
  })

  it('switches tab bodies when a different tab is selected', async () => {
    const { copilotOpen, copilotTab } = useCopilotPanel()
    copilotOpen.value = true
    copilotTab.value = 'chat'

    const wrapper = await mountSuspended(CopilotPanel, { global: { stubs } })
    await tabButton(wrapper, 'History').trigger('click')
    await nextTick()
    expect(copilotTab.value).toBe('history')
    expect(wrapper.find('[data-testid="chat-tab"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="history-tab"]').exists()).toBe(true)

    await tabButton(wrapper, 'Prompts').trigger('click')
    await nextTick()
    expect(copilotTab.value).toBe('prompts')
    expect(wrapper.find('[data-title-key="copilot.tabPromptsComingSoon"]').exists()).toBe(true)
  })

  it('the close button collapses the panel', async () => {
    const { copilotOpen } = useCopilotPanel()
    copilotOpen.value = true
    const wrapper = await mountSuspended(CopilotPanel, { global: { stubs } })
    await wrapper.find('button[aria-label="Close"]').trigger('click')
    expect(copilotOpen.value).toBe(false)
  })
})
