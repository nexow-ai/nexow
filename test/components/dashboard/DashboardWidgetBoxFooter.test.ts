// @vitest-environment nuxt
//
// The widget's builder footer: the APP badge and the editor tabs, moved off the header
// bar into a toolbar-style, header-height pill that slides along the widget's bottom edge.
//
// What matters:
//  - over the RUNNING widget it is an overlay, out of the way at rest — slid down,
//    transparent and click-through — revealed by the box's hover / focus / touch focus;
//  - under the BUILDER it is pinned in the flow (never over the chat composer), carries
//    the way back, and marks the open tab;
//  - its buttons mount lazily (boot cost), and each one opens its tab;
//  - app-only tabs and the APP badge follow the shared app map, and API follows the
//    builder's rule for app widgets; an open APP popover holds the hover bar up;
//  - dragged by its grips it slides along the bottom only, and the drop is persisted
//    through `update:pos` (a click on a tab is never a drag).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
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

const track = () => wrapper!.find('.widget-ftr-track')
const bar = () => wrapper!.find('.widget-ftr')
const labels = () => wrapper!.findAll('button').map(b => b.attributes('aria-label'))
const btn = (label: string) => wrapper!.findAllComponents({ name: 'UButton' })
  .find(b => b.attributes('aria-label') === label)

const HIDDEN_AT_REST = ['translate-y-[calc(100%+0.75rem)]', 'opacity-0', 'pointer-events-none']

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
    // The track spans the bottom edge and lets everything through; the pill is the bar.
    expect(track().classes()).toEqual(expect.arrayContaining(['absolute', 'inset-x-0', 'bottom-0', 'pointer-events-none']))
    expect(bar().classes()).toEqual(expect.arrayContaining([
      'absolute', 'h-7', 'rounded-[var(--ui-radius)]', 'border',
      ...HIDDEN_AT_REST,
      // Revealed by the box's hover and by keyboard focus inside the bar.
      'group-hover:translate-y-0', 'group-hover:opacity-100', 'group-hover:pointer-events-auto',
      'focus-within:translate-y-0', 'focus-within:opacity-100'
    ]))
    expect(track().attributes('role')).toBe('toolbar')
    // Toolbar-style: a grab grip at each end.
    expect(bar().findAll('.widget-ftr-grip')).toHaveLength(2)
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
    // Agents sits before Backend (visibleEditorTabs shows it for every code widget).
    expect(labels()).toEqual(['Chat', 'Docs', 'Code', 'Wires', 'Agents', 'Backend', 'Terminal', 'Stats'])
  })

  it('an app widget leads with the APP badge and adds Data after Backend', async () => {
    await mount()
    markWidgetApp(useWidgetAppState(), 'w1', true)
    await nextTick()
    expect(labels()[0]).toBe('App')
    expect(labels().indexOf('Data')).toBe(labels().indexOf('Backend') + 1)
    expect(wrapper!.findComponent(AppBadgeStub).props('side')).toBe('top')
  })

  it('a widget without a backend gets Data once its Public API stores records', async () => {
    await mount()
    expect(labels()).not.toContain('Data')
    markWidgetApp(useWidgetAppState(), 'w1', false, true)
    await nextTick()
    expect(labels().indexOf('Data')).toBe(labels().indexOf('Backend') + 1)
    // The boot path (no record) re-marks the tree without forgetting what the record said.
    markWidgetApp(useWidgetAppState(), 'w1', false)
    await nextTick()
    expect(labels()).toContain('Data')
  })

  // The old API tab is the Public API section of Backend, for app and browser-only alike.
  it('has no API tab for either kind of widget', async () => {
    await mount()
    expect(labels()).not.toContain('API')
    markWidgetApp(useWidgetAppState(), 'w1', true)
    await nextTick()
    expect(labels()).not.toContain('API')
    expect(labels()).toContain('Backend')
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
    expect(track().classes()).not.toContain('absolute')
    expect(track().classes()).toContain('shrink-0')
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

describe('DashboardWidgetBoxFooter drag along the bottom', () => {
  // Track 400px wide at x=0; pill 200px wide. Centred (pos 0.5) its left edge sits at
  // 8 + (400 - 16) * 0.5 - 200 * 0.5 = 100, and it can travel 400 - 200 - 16 = 184px.
  function layout() {
    const trackEl = track().element as HTMLElement
    const pillEl = bar().element as HTMLElement
    Object.defineProperty(trackEl, 'offsetWidth', { configurable: true, value: 400 })
    trackEl.getBoundingClientRect = () => ({ left: 0, width: 400, top: 0, height: 40, right: 400, bottom: 40, x: 0, y: 0, toJSON() {} }) as DOMRect
    pillEl.getBoundingClientRect = () => ({ left: 100, width: 200, top: 4, height: 28, right: 300, bottom: 32, x: 100, y: 4, toJSON() {} }) as DOMRect
  }

  async function drag(from: string, dx: number) {
    await wrapper!.find(from).trigger('pointerdown', { button: 0, pointerId: 1, clientX: 150 })
    await bar().trigger('pointermove', { pointerId: 1, buttons: 1, clientX: 150 + dx })
    await bar().trigger('pointerup', { pointerId: 1, clientX: 150 + dx })
  }

  it('sits where the widget says, by the same fraction of left and of its own width', async () => {
    await mount({ pos: 0.25 })
    const style = bar().attributes('style') ?? ''
    expect(style).toContain('* 0.25')
    expect(style).toContain('translateX(-25%)')
    await wrapper!.setProps({ pos: undefined })
    expect(bar().attributes('style')).toContain('* 0.5')
  })

  it('dragging a grip slides it along the bottom and persists the drop', async () => {
    await mount()
    layout()
    await drag('.widget-ftr-grip', 46)
    // (100 + 46 - 0 - 8) / 184 = 0.75
    expect(wrapper!.emitted('update:pos')).toEqual([[0.75]])
  })

  it('clamps to the ends of the edge', async () => {
    await mount()
    layout()
    await drag('.widget-ftr-grip', -500)
    await drag('.widget-ftr-grip', 500)
    expect(wrapper!.emitted('update:pos')).toEqual([[0], [1]])
  })

  it('stays up while it is being dragged, even off the box', async () => {
    await mount()
    layout()
    await wrapper!.find('.widget-ftr-grip').trigger('pointerdown', { button: 0, pointerId: 1, clientX: 150 })
    await bar().trigger('pointermove', { pointerId: 1, buttons: 1, clientX: 190 })
    expect(bar().attributes('data-dragging')).toBeDefined()
    expect(bar().classes()).toEqual(expect.arrayContaining(['translate-y-0', 'opacity-100', 'pointer-events-auto']))
    await bar().trigger('pointerup', { pointerId: 1, clientX: 190 })
    expect(bar().attributes('data-dragging')).toBeUndefined()
  })

  it('a press on a tab is a click, never a drag; a still click on a grip moves nothing', async () => {
    await mount()
    layout()
    await drag('[aria-label="Code"]', 60)
    await drag('.widget-ftr-grip', 1)
    expect(wrapper!.emitted('update:pos')).toBeUndefined()
  })

  // The press captures at once: a fast first move must not outrun the pill onto the
  // widget's iframe (found in the browser — a quick flick left lost the drag).
  it('captures the pointer on the press, so a fast first move keeps the drag', async () => {
    await mount()
    layout()
    const capture = vi.fn()
    ;(bar().element as HTMLElement).setPointerCapture = capture
    await wrapper!.find('.widget-ftr-grip').trigger('pointerdown', { button: 0, pointerId: 1, clientX: 150 })
    expect(capture).toHaveBeenCalledWith(1)
    await bar().trigger('pointermove', { pointerId: 1, buttons: 1, clientX: -2000 })
    await bar().trigger('pointerup', { pointerId: 1, clientX: -2000 })
    expect(wrapper!.emitted('update:pos')).toEqual([[0]])
  })

  it('a move with the button already released is not a drag', async () => {
    await mount()
    layout()
    await wrapper!.find('.widget-ftr-grip').trigger('pointerdown', { button: 0, pointerId: 1, clientX: 150 })
    await bar().trigger('pointermove', { pointerId: 1, buttons: 0, clientX: 250 })
    await bar().trigger('pointerup', { pointerId: 1, clientX: 250 })
    expect(wrapper!.emitted('update:pos')).toBeUndefined()
  })

  // Counted from the presses, not `dblclick`: a captured press's clicks are retargeted to
  // the pill, so the grip never saw its own double-click in the browser.
  async function tap(at = 150) {
    await wrapper!.find('.widget-ftr-grip').trigger('pointerdown', { button: 0, pointerId: 1, clientX: at })
    await bar().trigger('pointerup', { pointerId: 1, clientX: at })
  }

  it('double-tapping a grip centres it again', async () => {
    await mount({ pos: 0.1 })
    await tap()
    expect(wrapper!.emitted('update:pos')).toBeUndefined()
    await tap()
    expect(wrapper!.emitted('update:pos')).toEqual([[0.5]])
  })

  it('two taps far apart in time are two clicks, not a double-tap', async () => {
    vi.useFakeTimers()
    try {
      await mount({ pos: 0.1 })
      await tap()
      vi.advanceTimersByTime(600)
      await tap()
      expect(wrapper!.emitted('update:pos')).toBeUndefined()
    }
    finally {
      vi.useRealTimers()
    }
  })
})

