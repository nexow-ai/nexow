// The composer's controls bar and panel: the toggles write the shared Copilot prefs
// and the CRT skin; Compact is only reported up (CopilotChatTab owns compacting).
import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotChatControls from '~/components/copilot/CopilotChatControls.vue'
import { useCopilotPrefs } from '~/composables/copilot/useCopilotPrefs'
import { useCopilotPanel } from '~/composables/ui-chrome/useCopilotPanel'

function mount(over: Record<string, unknown> = {}) {
  const { prefs } = useCopilotPrefs()
  prefs.value = { ...prefs.value, controlsOpen: true, webSearch: false, reasoningLevel: 'fast' }
  return mountSuspended(CopilotChatControls, {
    props: {
      prefs: prefs.value,
      model: 'claude-opus-4-8',
      contextTokens: 1000,
      contextRatio: 0.3,
      now: Date.UTC(2026, 0, 1, 12, 0, 0),
      showCompact: true,
      compacting: false,
      streaming: false,
      ...over
    }
  })
}

const button = (wrapper: Awaited<ReturnType<typeof mount>>, label: string) =>
  wrapper.find(`button[aria-label="${label}"]`)

describe('CopilotChatControls', () => {
  it('flips a tool and sets the reasoning level in the shared prefs', async () => {
    const { prefs } = useCopilotPrefs()
    const wrapper = await mount()
    await button(wrapper, 'Web').trigger('click')
    expect(prefs.value.webSearch).toBe(true)
    await button(wrapper, 'Deep').trigger('click')
    expect(prefs.value.reasoningLevel).toBe('deep')
  })

  it('switches the CRT skin', async () => {
    const { copilotCrt } = useCopilotPanel()
    const before = copilotCrt.value
    const wrapper = await mount()
    await button(wrapper, 'CRT mode').trigger('click')
    expect(copilotCrt.value).toBe(!before)
  })

  it('shows the clock for the time it is given', async () => {
    const wrapper = await mount()
    expect(wrapper.find('time').attributes('datetime')).toBe('2026-01-01T12:00:00.000Z')
  })

  it('reports Compact up, and holds it while a turn streams', async () => {
    const wrapper = await mount()
    await button(wrapper, 'Compact').trigger('click')
    expect(wrapper.emitted('compact')).toHaveLength(1)
    const busy = await mount({ streaming: true })
    expect(button(busy, 'Compact').attributes('disabled')).toBeDefined()
  })

  it('hides the panel when it is closed', async () => {
    const { prefs } = useCopilotPrefs()
    const wrapper = await mount()
    prefs.value = { ...prefs.value, controlsOpen: false }
    await wrapper.setProps({ prefs: prefs.value })
    expect(button(wrapper, 'Web').exists()).toBe(false)
  })
})
