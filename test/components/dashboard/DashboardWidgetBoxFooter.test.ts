// @vitest-environment nuxt
//
// The widget's builder footer: the APP badge and the editor tabs, moved off the header
// bar into a header-height bar along the widget's bottom edge.
//
// What matters:
//  - over the RUNNING widget it is an overlay, out of the way at rest — slid down,
//    transparent and click-through — revealed by the box's hover / focus / touch focus;
//  - under the BUILDER it is pinned in the flow (never over the chat composer), carries
//    the way back, and marks the open tab;
//  - its buttons mount lazily (boot cost), and each one opens its tab;
//  - app-only tabs and the APP badge follow the shared app map; a phone gets its one
//    editor; an open APP popover holds the hover bar up.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import Footer from '~/components/dashboard/DashboardWidgetBoxFooter.vue'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetAppState, markWidgetApp } from '~/composables/widgets/useWidgetAppState'

// The badge has its own suite; here it only has to show up and report open state.
const AppBadgeStub = defineComponent({
  name: 'WidgetsAppBadge',
  props: { widgetId: String, side: String },
  emits: ['update:open'],
  setup: (_, { emit }) => () =>
    h('button', { 'class': 'app-badge', 'aria-label': 'App', 'onClick': () => emit('update:open', true) })
})

let wrapper: VueWrapper | null = null

async function mount(props: Record<string, unknown> = {}) {
  wrapper = await mountSuspended(Footer, {
    props: { widgetId: 'w1', isPrompt: false, armed: true, ...props },
    global: { stubs: { WidgetsAppBadge: AppBadgeStub } }
  })
  return wrapper
}

const bar = () => wrapper!.find('.widget-ftr')
const labels = () => wrapper!.findAll('button').map(b => b.attributes('aria-label'))
const btn = (label: string) => wrapper!.findAllComponents({ name: 'UButton' })
  .find(b => b.attributes('aria-label') === label)

const HIDDEN_AT_REST = ['translate-y-full', 'opacity-0', 'pointer-events-none']

beforeEach(() => {
  useWidgetView().set('w1', 'ui')
  useWidgetEditorTab().clear('w1')
  markWidgetApp(useWidgetAppState(), 'w1', false)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

describe('DashboardWidgetBoxFooter over the running widget', () => {
  it('overlays the bottom of the body at header height, hidden at rest', async () => {
    await mount()
    expect(bar().classes()).toEqual(expect.arrayContaining([
      'absolute', 'inset-x-0', 'bottom-0', 'h-7',
      ...HIDDEN_AT_REST,
      // Revealed by the box's hover and by keyboard focus inside the bar.
      'group-hover:translate-y-0', 'group-hover:opacity-100', 'group-hover:pointer-events-auto',
      'focus-within:translate-y-0', 'focus-within:opacity-100'
    ]))
    expect(bar().attributes('role')).toBe('toolbar')
  })

  it('touch has no hover — a coarse pointer shows it on the focused widget only', async () => {
    await mount({ active: false })
    expect(bar().classes()).not.toContain('pointer-coarse:opacity-100')
    await wrapper!.setProps({ active: true })
    expect(bar().classes()).toContain('pointer-coarse:opacity-100')
  })

  it('does not mount its buttons until armed', async () => {
    await mount({ armed: false })
    expect(wrapper!.findAll('button')).toHaveLength(0)
    await wrapper!.setProps({ armed: true })
    expect(labels()).toContain('Chat')
  })

  it('carries the editor tabs in the builder strip order, app-only ones hidden', async () => {
    await mount()
    expect(labels()).toEqual(['Chat', 'Wires', 'Docs', 'Code', 'API', 'Terminal', 'Stats'])
  })

  it('an app widget leads with the APP badge and adds Backend and Data', async () => {
    await mount()
    markWidgetApp(useWidgetAppState(), 'w1', true)
    await nextTick()
    expect(labels()[0]).toBe('App')
    expect(labels()).toEqual(expect.arrayContaining(['Backend', 'Data']))
    expect(wrapper!.findComponent(AppBadgeStub).props('side')).toBe('top')
  })

  it('an open APP popover holds the bar up after the pointer leaves the box', async () => {
    markWidgetApp(useWidgetAppState(), 'w1', true)
    await mount()
    await wrapper!.find('.app-badge').trigger('click')
    expect(bar().classes()).toEqual(expect.arrayContaining(['translate-y-0', 'opacity-100', 'pointer-events-auto']))
    for (const c of HIDDEN_AT_REST) expect(bar().classes()).not.toContain(c)
  })

  it('a click opens the builder on that tab', async () => {
    await mount()
    await wrapper!.find('[aria-label="Docs"]').trigger('click')
    expect(useWidgetView().get('w1')).toBe('prompt')
    expect(useWidgetEditorTab().get('w1')).toBe('docs')
  })
})

describe('DashboardWidgetBoxFooter under the builder', () => {
  it('is pinned in the flow, not an overlay, and mounts without a hover', async () => {
    await mount({ isPrompt: true, armed: false })
    expect(bar().classes()).toContain('h-7')
    expect(bar().classes()).not.toContain('absolute')
    for (const c of HIDDEN_AT_REST) expect(bar().classes()).not.toContain(c)
    expect(labels()).toContain('Show widget')
  })

  // "Show widget" is the way BACK. Painting it selected while a tab is open made it
  // look like both the widget and the tab were the current view.
  it('marks the open tab, never the way back', async () => {
    useWidgetEditorTab().set('w1', 'code')
    await mount({ isPrompt: true })
    expect(btn('Show widget')!.props('color')).toBe('neutral')
    expect(btn('Show widget')!.props('variant')).toBe('ghost')
    expect(btn('Code')!.props('color')).toBe('primary')
    expect(btn('Code')!.props('variant')).toBe('soft')
    expect(btn('Chat')!.props('variant')).toBe('ghost')
  })

  it('"Show widget" returns to the running view; the open tab toggles back too', async () => {
    useWidgetView().set('w1', 'prompt')
    useWidgetEditorTab().set('w1', 'code')
    await mount({ isPrompt: true })
    await wrapper!.find('[aria-label="Show widget"]').trigger('click')
    expect(useWidgetView().get('w1')).toBe('ui')

    useWidgetView().set('w1', 'prompt')
    await wrapper!.find('[aria-label="Code"]').trigger('click')
    expect(useWidgetView().get('w1')).toBe('ui')
  })
})
