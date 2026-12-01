import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotPanel from '~/components/copilot/CopilotPanel.vue'
import { useCopilotPanel } from '~/composables/ui-chrome/useCopilotPanel'
import { useKwamiPanel } from '~/composables/ui-chrome/useKwamiPanel'

const stubs = {
  CopilotChatTab: { template: '<div data-testid="chat-tab" />' },
  CopilotHistoryTab: { template: '<div data-testid="history-tab" />' },
  CopilotSkillsTab: { template: '<div data-testid="skills-tab" />' },
  // The real body creates a WebGL context — its own suite's business.
  KwamiBody: { template: '<div data-testid="kwami-tab" />' }
}

describe('CopilotPanel', () => {
  const tabButton = (wrapper: Awaited<ReturnType<typeof mountSuspended>>, label: string) =>
    wrapper.find(`button[aria-label="${label}"]`)

  it('renders the Chat, History and Skills tabs with Chat active by default', async () => {
    const { copilotOpen, copilotTab } = useCopilotPanel()
    copilotOpen.value = true
    copilotTab.value = 'chat'

    const wrapper = await mountSuspended(CopilotPanel, { global: { stubs } })
    expect(tabButton(wrapper, 'Chat').exists()).toBe(true)
    expect(tabButton(wrapper, 'History').exists()).toBe(true)
    expect(tabButton(wrapper, 'Skills').exists()).toBe(true)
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

    await tabButton(wrapper, 'Skills').trigger('click')
    await nextTick()
    expect(copilotTab.value).toBe('skills')
    expect(wrapper.find('[data-testid="skills-tab"]').exists()).toBe(true)
  })

  it('the close button collapses the panel', async () => {
    const { copilotOpen } = useCopilotPanel()
    copilotOpen.value = true
    const wrapper = await mountSuspended(CopilotPanel, { global: { stubs } })
    await wrapper.find('button[aria-label="Close"]').trigger('click')
    expect(copilotOpen.value).toBe(false)
  })

  // Kwami was a top-level panel until 2026-11-01; its header button moved in here.
  it('hosts Kwami as a tab labelled Nexow, mounted only while the panel is open', async () => {
    const { copilotOpen, copilotTab } = useCopilotPanel()
    copilotOpen.value = true
    copilotTab.value = 'chat'

    const wrapper = await mountSuspended(CopilotPanel, { global: { stubs } })
    await tabButton(wrapper, 'Nexow').trigger('click')
    await nextTick()
    expect(copilotTab.value).toBe('kwami')
    expect(wrapper.find('[data-testid="kwami-tab"]').exists()).toBe(true)

    // A closed panel must not hold a GL context or paint frames.
    copilotOpen.value = false
    await nextTick()
    expect(wrapper.find('[data-testid="kwami-tab"]').exists()).toBe(false)
    copilotTab.value = 'chat'
  })

  it('openKwami opens the Copilot on Kwami; closing it spares the chat', () => {
    const { copilotOpen, copilotTab } = useCopilotPanel()
    const { kwamiOpen, openKwami } = useKwamiPanel()
    copilotOpen.value = false
    copilotTab.value = 'chat'
    openKwami()
    expect(copilotOpen.value).toBe(true)
    expect(copilotTab.value).toBe('kwami')
    expect(kwamiOpen.value).toBe(true)

    copilotTab.value = 'chat'
    kwamiOpen.value = false
    expect(copilotOpen.value).toBe(true)

    copilotTab.value = 'kwami'
    kwamiOpen.value = false
    expect(copilotOpen.value).toBe(false)
    copilotTab.value = 'chat'
  })
})
