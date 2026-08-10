import { beforeEach, describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import LogsTab from '~/components/widgets/LogsTab.vue'
import {
  __resetPersistedStateBindingsForTests,
  reloadPersistedBooleanState
} from '~/composables/ui-chrome/usePersistedState'

const KEY = 'nexow-widget-log-terminal'

// Props are surfaced as data attributes rather than read through findComponent:
// the stubs are plain option objects, so there is no component definition to
// look them up by.
const stubs = {
  WidgetsLogPanel: {
    template: '<div class="list-body"><button class="child-clear" @click="$emit(\'clear\')" /><slot name="toolbar" /></div>',
    props: ['entries']
  },
  WidgetsLogTerminal: {
    template: '<div class="term-body" :data-autofocus="String(!!autoFocus)" :data-widget="widgetId" :data-version="versionId"><button class="child-clear" @click="$emit(\'clear\')" /><slot name="toolbar" /></div>',
    props: ['entries', 'widgetId', 'widgetTitle', 'versionId', 'autoFocus']
  }
}

const props = { entries: [], widgetId: 'w1', widgetTitle: 'Chart', versionId: 'v1' }

/** The switch names the view it takes you TO, so its label flips with the mode. */
function toggleButton(wrapper: VueWrapper) {
  return wrapper.findAll('button').find((b) => {
    const label = b.attributes('aria-label')
    return label === 'Show plain logs' || label === 'Show terminal'
  })!
}

describe('LogsTab', () => {
  beforeEach(() => {
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
    // The bind guard and storage are not enough: the toggle is backed by
    // useState, which is shared for the whole file, so the VALUE has to be reset
    // too or each case inherits the previous one's mode.
    reloadPersistedBooleanState(KEY, true)
  })

  it('opens on the terminal, which is what the tab is named for', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    expect(wrapper.find('.term-body').exists()).toBe(true)
    expect(wrapper.find('.list-body').exists()).toBe(false)
  })

  it('offers the plain log list, labelled by where it takes you', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    const btn = toggleButton(wrapper)
    expect(btn.attributes('aria-label')).toBe('Show plain logs')
    expect(btn.text()).toContain('Logs')
    // Kept out of the copy/clear cluster: as a bare ghost icon among them it
    // read as a minor utility and went unnoticed.
    expect(wrapper.find('.mode-sep').exists()).toBe(true)
  })

  it('switches to the list, and offers the way back', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    await toggleButton(wrapper).trigger('click')
    expect(wrapper.find('.list-body').exists()).toBe(true)
    expect(wrapper.find('.term-body').exists()).toBe(false)
    const btn = toggleButton(wrapper)
    expect(btn.attributes('aria-label')).toBe('Show terminal')
    expect(btn.text()).toContain('Terminal')
  })

  it('remembers the choice', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    await toggleButton(wrapper).trigger('click')
    expect(localStorage.getItem(KEY)).toBe('false')
  })

  it('opens straight into the list when that was the last choice', async () => {
    localStorage.setItem(KEY, 'false')
    reloadPersistedBooleanState(KEY, true)
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    expect(wrapper.find('.list-body').exists()).toBe(true)
  })

  it('does not steal focus when the terminal is simply the default view', async () => {
    // Only a switch CLICK should focus the composer; otherwise opening the tab
    // would pull focus off the canvas every single time.
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    expect(wrapper.find('.term-body').attributes('data-autofocus')).toBe('false')
  })

  it('focuses the composer when the user switches back into the terminal', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    await toggleButton(wrapper).trigger('click')
    await toggleButton(wrapper).trigger('click')
    expect(wrapper.find('.term-body').attributes('data-autofocus')).toBe('true')
  })

  it('passes the widget identity through to the terminal', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    const term = wrapper.find('.term-body')
    expect(term.attributes('data-widget')).toBe('w1')
    expect(term.attributes('data-version')).toBe('v1')
  })

  it('bubbles clear from either body', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    await wrapper.find('.term-body .child-clear').trigger('click')
    await toggleButton(wrapper).trigger('click')
    await wrapper.find('.list-body .child-clear').trigger('click')
    expect(wrapper.emitted('clear')).toHaveLength(2)
  })
})
