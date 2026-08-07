// The empty state every Library tab falls back to. It takes i18n KEYS, not text —
// a tab that passed a literal would render the key path to the user, so the
// translation happening here is the whole contract.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryWelcomePanel from '~/components/library/LibraryWelcomePanel.vue'

const BASE = {
  icon: 'i-lucide-group',
  titleKey: 'library.welcome.groups.title',
  bodyKey: 'library.welcome.groups.body'
}

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(LibraryWelcomePanel, { props: { ...BASE, ...props } })

describe('LibraryWelcomePanel', () => {
  it('translates the title and body keys it is given', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('Widget groups')
    expect(wrapper.text()).toContain('A group bundles several widgets into one container')
    expect(wrapper.text()).not.toContain('library.welcome')
  })

  it('shows the icon the tab picked', async () => {
    const wrapper = await mount({ icon: 'i-lucide-layers' })

    expect(wrapper.find('[name="i-lucide-layers"]').exists()).toBe(true)
  })

  // Some tabs (saved groups) have no action to offer — the panel is informational
  // and an unlabelled button would be a dead control.
  it('has no action button unless one is labelled', async () => {
    const wrapper = await mount()

    expect(wrapper.findComponent({ name: 'UButton' }).exists()).toBe(false)
  })

  it('translates the action label and reports the click', async () => {
    const wrapper = await mount({ actionLabelKey: 'library.welcome.groups.action' })
    const button = wrapper.findComponent({ name: 'UButton' })

    expect(button.props('label')).toBe('Add widget')
    await button.trigger('click')
    expect(wrapper.emitted('action')).toHaveLength(1)
  })

  it('defaults the action icon to a plus', async () => {
    const wrapper = await mount({ actionLabelKey: 'library.welcome.groups.action' })

    expect(wrapper.findComponent({ name: 'UButton' }).props('icon')).toBe('i-lucide-plus')
  })

  it('takes an action icon when the tab supplies one', async () => {
    const wrapper = await mount({
      actionLabelKey: 'library.welcome.groups.action',
      actionIcon: 'i-lucide-sparkles'
    })

    expect(wrapper.findComponent({ name: 'UButton' }).props('icon')).toBe('i-lucide-sparkles')
  })

  it('appends the hint when there is one', async () => {
    const wrapper = await mount({ hintKey: 'library.welcome.groups.hint' })

    expect(wrapper.text()).toContain('Shift-click widgets')
  })

  it('omits the hint paragraph when there is none', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).not.toContain('Shift-click widgets')
  })
})
