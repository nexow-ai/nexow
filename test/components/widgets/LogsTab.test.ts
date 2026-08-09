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

function toggleButton(wrapper: VueWrapper) {
  return wrapper.findAll('button').find((b) => b.attributes('aria-label') === 'Terminal mode')!
}

describe('LogsTab', () => {
  beforeEach(() => {
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
    // The bind guard and storage are not enough: the toggle is backed by
    // useState, which is shared for the whole file, so the VALUE has to be reset
    // too or each case inherits the previous one's mode.
    reloadPersistedBooleanState(KEY, false)
  })

  it('shows the plain log list by default', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    expect(wrapper.find('.list-body').exists()).toBe(true)
    expect(wrapper.find('.term-body').exists()).toBe(false)
    expect(toggleButton(wrapper).attributes('aria-pressed')).toBe('false')
  })

  it('switches to the terminal and reflects it on the toggle', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    await toggleButton(wrapper).trigger('click')
    expect(wrapper.find('.term-body').exists()).toBe(true)
    expect(wrapper.find('.list-body').exists()).toBe(false)
    expect(toggleButton(wrapper).attributes('aria-pressed')).toBe('true')
  })

  it('advertises the terminal with a label, not just an icon', async () => {
    // As a bare ghost icon in the same cluster as copy and clear it read as a
    // minor action and went unnoticed.
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    expect(toggleButton(wrapper).text()).toContain('Terminal')
    expect(wrapper.find('.mode-sep').exists()).toBe(true)
  })

  it('drops the label once active, where the width is worth more', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    await toggleButton(wrapper).trigger('click')
    expect(toggleButton(wrapper).text()).not.toContain('Terminal')
  })

  it('remembers the choice', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    await toggleButton(wrapper).trigger('click')
    expect(localStorage.getItem(KEY)).toBe('true')
  })

  it('opens straight into the terminal when that was the last choice', async () => {
    localStorage.setItem(KEY, 'true')
    reloadPersistedBooleanState(KEY, false)
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    expect(wrapper.find('.term-body').exists()).toBe(true)
  })

  it('does not steal focus when mounting from the persisted preference', async () => {
    // Only a toggle CLICK should focus the composer; otherwise opening the Logs
    // tab would pull focus off the canvas every single time.
    localStorage.setItem(KEY, 'true')
    reloadPersistedBooleanState(KEY, false)
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    expect(wrapper.find('.term-body').attributes('data-autofocus')).toBe('false')
  })

  it('asks the terminal to focus when the user toggles into it', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    await toggleButton(wrapper).trigger('click')
    expect(wrapper.find('.term-body').attributes('data-autofocus')).toBe('true')
  })

  it('passes the widget identity through to the terminal', async () => {
    localStorage.setItem(KEY, 'true')
    reloadPersistedBooleanState(KEY, false)
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    const term = wrapper.find('.term-body')
    expect(term.attributes('data-widget')).toBe('w1')
    expect(term.attributes('data-version')).toBe('v1')
  })

  it('bubbles clear from either body', async () => {
    const wrapper = await mountSuspended(LogsTab, { props, global: { stubs } })
    await wrapper.find('.list-body .child-clear').trigger('click')
    await toggleButton(wrapper).trigger('click')
    await wrapper.find('.term-body .child-clear').trigger('click')
    expect(wrapper.emitted('clear')).toHaveLength(2)
  })
})
