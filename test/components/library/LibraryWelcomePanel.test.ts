// The empty state every Library tab falls back to. It takes i18n KEYS, not text —
// a tab that passed a literal would render the key path to the user, so the
// translation happening here is the whole contract.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryWelcomePanel from '~/components/library/LibraryWelcomePanel.vue'

const BASE = {
  icon: 'i-lucide-link',
  titleKey: 'library.welcome.links.title',
  bodyKey: 'library.welcome.links.body'
}

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(LibraryWelcomePanel, { props: { ...BASE, ...props } })

describe('LibraryWelcomePanel', () => {
  it('translates the title and body keys it is given', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('Widget links')
    expect(wrapper.text()).toContain('A link pipes data between two widgets')
    expect(wrapper.text()).not.toContain('library.welcome')
  })

  it('shows the icon the tab picked', async () => {
    const wrapper = await mount({ icon: 'i-lucide-group' })

    expect(wrapper.find('[name="i-lucide-group"]').exists()).toBe(true)
  })

  // Some tabs (saved groups) have no action to offer — the panel is informational
  // and an unlabelled button would be a dead control.
  it('has no action button unless one is labelled', async () => {
    const wrapper = await mount()

    expect(wrapper.findComponent({ name: 'UButton' }).exists()).toBe(false)
  })

  it('translates the action label and reports the click', async () => {
    const wrapper = await mount({ actionLabelKey: 'library.welcome.links.action' })
    const button = wrapper.findComponent({ name: 'UButton' })

    expect(button.props('label')).toBe('Add widget')
    await button.trigger('click')
    expect(wrapper.emitted('action')).toHaveLength(1)
  })

  it('defaults the action icon to a plus', async () => {
    const wrapper = await mount({ actionLabelKey: 'library.welcome.links.action' })

    expect(wrapper.findComponent({ name: 'UButton' }).props('icon')).toBe('i-lucide-plus')
  })

  it('takes an action icon when the tab supplies one', async () => {
    const wrapper = await mount({
      actionLabelKey: 'library.welcome.links.action',
      actionIcon: 'i-lucide-sparkles'
    })

    expect(wrapper.findComponent({ name: 'UButton' }).props('icon')).toBe('i-lucide-sparkles')
  })

  it('appends the hint when there is one', async () => {
    const wrapper = await mount({ hintKey: 'library.welcome.links.hint' })

    expect(wrapper.text()).toContain('Right-click a widget')
  })

  it('omits the hint paragraph when there is none', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).not.toContain('Right-click a widget')
  })
})
