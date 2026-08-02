// The "not built yet" panel for a Copilot tab. It takes i18n KEYS, not text —
// a caller that passed a literal would render the key path at the user, which is
// the one failure a component this small can actually have.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotPlaceholderTab from '~/components/copilot/CopilotPlaceholderTab.vue'

const mount = (props: Record<string, string>) =>
  mountSuspended(CopilotPlaceholderTab, {
    props: {
      icon: 'i-lucide-bookmark',
      titleKey: 'copilot.tabPromptsComingSoon',
      bodyKey: 'copilot.tabPromptsComingSoonDesc',
      ...props
    }
  })

describe('CopilotPlaceholderTab', () => {
  it('translates the keys it is given rather than printing them', async () => {
    const wrapper = await mount({})

    expect(wrapper.text()).toContain('Saved prompts are coming soon')
    expect(wrapper.text()).toContain('Store reusable prompts')
    expect(wrapper.text()).not.toContain('copilot.tab')
  })

  it('shows the icon the tab picked', async () => {
    const wrapper = await mount({ icon: 'i-lucide-history' })

    expect(wrapper.find('[name="i-lucide-history"]').exists()).toBe(true)
  })

  // It is an empty state, not content: dimmed and centred so it does not compete
  // with the tab strip above it.
  it('reads as an empty state', async () => {
    const wrapper = await mount({})

    expect(wrapper.classes()).toContain('text-center')
    expect(wrapper.find('.text-dimmed').exists()).toBe(true)
  })
})
