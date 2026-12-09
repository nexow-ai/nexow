// @vitest-environment nuxt
//
// The widget header's own right-click menu — the one that shows and hides the
// bar's pieces, mirroring the header panel strip's button menu.
//
// What matters here is the wiring, not the markup:
//
//  - the two chrome clusters CLAIM the right-click (capture + stop), so the menu
//    opens instead of WidgetBox's widget menu, while the title between them
//    still bubbles — that's what keeps the widget menu reachable from the bar;
//  - a checkbox row actually removes the control from the bar, and the choice
//    survives in storage (it is one app-wide setting, not per widget);
//  - hide everything and a stub takes the cluster's place, because a hidden
//    button can't be right-clicked and the user would otherwise be stuck.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import Header from '~/components/dashboard/DashboardWidgetBoxHeader.vue'
import {
  WIDGET_HEADER_ITEMS,
  useWidgetHeaderItems
} from '~/composables/widgets/useWidgetHeaderItems'
import { useOverlayContextMenu } from '~/composables/ui-chrome/useOverlayContextMenu'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetContentKinds } from '~/composables/widgets/useWidgetContentKinds'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'

const STORAGE_KEY = 'nexow-widget-header-hidden'

// "Save to library" goes through the shared canvas-save composable; the save itself is
// covered in useWidgetLibrary.test.ts.
const { saveToLibrary } = vi.hoisted(() => ({ saveToLibrary: vi.fn(async () => true) }))
mockNuxtImport('useSaveCanvasWidget', () => () => ({
  saveToLibrary,
  savingWidgetId: { value: null }
}))

let wrapper: VueWrapper | null = null
/** Right-clicks that made it past the header — i.e. reached WidgetBox. */
const hostContextMenu = vi.fn()

async function mount(props: Record<string, unknown> = {}, arm = true) {
  const resolved = {
    widgetId: 'w1',
    title: 'W',
    isLocked: false,
    maximized: false,
    isPrompt: false,
    ...props
  }
  // Wrapped in a host that listens the way WidgetBox does, so "did this bubble?"
  // is an assertion rather than a guess.
  wrapper = await mountSuspended(defineComponent({
    setup: () => () => h('div', { onContextmenu: hostContextMenu }, [h(Header, resolved)])
  }))
  // The hover-action cluster mounts on first pointer contact (see arm() in the component), the
  // way a user reaches it. Tests that exercise those controls start from that state.
  if (arm) {
    await wrapper.find('.widget-hdr').trigger('pointerenter')
    await nextTick()
  }
  return wrapper
}

/** The menu is teleported to <body>; `.at(-1)` skips a same-text control the
 *  bar itself renders earlier in the document. */
function menuRow(label: string) {
  return [...document.body.querySelectorAll('button')]
    .filter(b => b.textContent?.trim() === label)
    .at(-1)
}

beforeEach(() => {
  localStorage.clear()
  __resetPersistedStateBindingsForTests()
  // useState survives between cases in one file — start every test on a full bar
  // with no menu open.
  useWidgetHeaderItems().showAll()
  useOverlayContextMenu().close()
  hostContextMenu.mockClear()
  // A code widget unless a case says otherwise: View.vue publishes this once the code is in.
  useWidgetContentKinds().set('w1', { kind: 'code', editor: 'builder' })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

describe('DashboardWidgetBoxHeader lazy actions', () => {
  it('does not mount the hover-action buttons until the header is touched', async () => {
    await mount({}, false)
    expect(wrapper!.find('[aria-label="Close widget"]').exists()).toBe(false)
    await wrapper!.find('.widget-hdr').trigger('pointerenter')
    await nextTick()
    expect(wrapper!.find('[aria-label="Close widget"]').exists()).toBe(true)
  })

  it('mounts them on keyboard focus too', async () => {
    await mount({}, false)
    await wrapper!.find('.widget-hdr').trigger('focusin')
    await nextTick()
    expect(wrapper!.find('[aria-label="Close widget"]').exists()).toBe(true)
  })
})

describe('DashboardWidgetBoxHeader tile action', () => {
  it('collapses to a tile from either the icon or overflow, independently of title collapse', async () => {
    const wrapper = await mount()
    const header = wrapper.findComponent(Header)

    await wrapper.find('[aria-label="Collapse to tile"]').trigger('click')
    expect(header.emitted('collapseToTile')).toEqual([[]])
    expect(header.emitted('expandTitle')).toBeUndefined()

    await wrapper.find('[aria-label="Widget actions"]').trigger('click')
    await nextTick()
    menuRow('Window')!.click()
    await nextTick()
    menuRow('Collapse to tile')!.click()
    await nextTick()

    expect(header.emitted('collapseToTile')).toEqual([[], []])
    expect(header.emitted('expandTitle')).toBeUndefined()
  })

  // The bar used to carry a "Collapse to title" toggle here. It was removed on
  // purpose: collapsing now lives only in the widget's right-click menu (and the
  // toggle-collapse action), so the bar no longer offers it on an open widget.
  it('offers no collapse-to-title button on an open widget', async () => {
    const wrapper = await mount()
    expect(wrapper.find('[aria-label="Collapse to title"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Expand widget"]').exists()).toBe(false)
  })

  // A widget that is already collapsed is only its title bar, so the bar has to
  // keep the way back out.
  it('keeps the expand button on a widget collapsed to its title', async () => {
    const wrapper = await mount({ collapsed: true })
    const header = wrapper.findComponent(Header)
    expect(wrapper.find('[aria-label="Collapse to title"]').exists()).toBe(false)

    await wrapper.find('[aria-label="Expand widget"]').trigger('click')
    expect(header.emitted('expandTitle')).toEqual([[]])
    expect(header.emitted('collapseToTile')).toBeUndefined()
  })

  it('offers no expand button on a locked collapsed widget', async () => {
    const wrapper = await mount({ collapsed: true, isLocked: true })
    expect(wrapper.find('[aria-label="Expand widget"]').exists()).toBe(false)
  })

  it('offers no tile action on a locked widget', async () => {
    const wrapper = await mount({ isLocked: true })
    expect(wrapper.find('[aria-label="Collapse to tile"]').exists()).toBe(false)

    await wrapper.find('[aria-label="Widget actions"]').trigger('click')
    await nextTick()
    menuRow('Window')!.click()
    await nextTick()

    expect(menuRow('Maximize')).toBeTruthy()
    expect(menuRow('Collapse to tile')).toBeUndefined()
    expect(wrapper.findComponent(Header).emitted('collapseToTile')).toBeUndefined()
  })

  it('hides the tile action from both doors when its header item is unchecked', async () => {
    const wrapper = await mount()
    await wrapper.find('[aria-label="Close widget"]').trigger('contextmenu')
    menuRow('Collapse to tile')!.click()
    await nextTick()
    useOverlayContextMenu().close()
    await nextTick()

    expect(wrapper.find('[aria-label="Collapse to tile"]').exists()).toBe(false)
    expect(useWidgetHeaderItems().isVisible('tile')).toBe(false)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({ tile: true })

    await wrapper.find('[aria-label="Widget actions"]').trigger('click')
    await nextTick()
    menuRow('Window')!.click()
    await nextTick()

    expect(menuRow('Maximize')).toBeTruthy()
    expect(menuRow('Collapse to tile')).toBeUndefined()
    expect(wrapper.findComponent(Header).emitted('collapseToTile')).toBeUndefined()
  })
})

describe('DashboardWidgetBoxHeader chrome menu', () => {
  it('right-clicking the controls opens the chrome menu instead of the widget menu', async () => {
    await mount()

    await wrapper!.find('[aria-label="Close widget"]').trigger('contextmenu')

    expect(document.body.textContent).toContain('Header items')
    expect(document.body.textContent).toContain('Connections')
    // Claimed, not shared: WidgetBox must not also open its own menu.
    expect(hostContextMenu).not.toHaveBeenCalled()
  })

  it('right-clicking the leading badge cluster opens the same menu', async () => {
    await mount()

    await wrapper!.find('div.contents').trigger('contextmenu')

    expect(document.body.textContent).toContain('Header items')
    expect(hostContextMenu).not.toHaveBeenCalled()
  })

  it('right-clicking the title still bubbles, so the widget menu survives', async () => {
    await mount()

    await wrapper!.find('span').trigger('contextmenu')

    expect(hostContextMenu).toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('Header items')
  })

  it('unchecking a row drops that control from the bar and remembers it', async () => {
    await mount()
    expect(wrapper!.find('[aria-label="Rerender widget"]').exists()).toBe(true)

    await wrapper!.find('[aria-label="Close widget"]').trigger('contextmenu')
    menuRow('Rerender')!.click()
    await nextTick()

    expect(wrapper!.find('[aria-label="Rerender widget"]').exists()).toBe(false)
    // One app-wide setting, so it has to outlive the widget that toggled it.
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({ rerender: true })
  })

  it('a checkbox row keeps the menu open so several can be flipped in one go', async () => {
    await mount()

    await wrapper!.find('[aria-label="Close widget"]').trigger('contextmenu')
    menuRow('Rerender')!.click()
    await nextTick()
    menuRow('Publish')!.click()
    await nextTick()

    expect(wrapper!.find('[aria-label="Publish widget"]').exists()).toBe(false)
    expect(document.body.textContent).toContain('Header items')
  })

  it('with every piece hidden a stub keeps the menu reachable', async () => {
    const items = useWidgetHeaderItems()
    for (const item of WIDGET_HEADER_ITEMS) items.toggle(item.id)
    await mount()

    expect(wrapper!.find('[aria-label="Close widget"]').exists()).toBe(false)
    const stub = wrapper!.find('[aria-label="Header items — right-click to show buttons"]')
    expect(stub.exists()).toBe(true)

    // Left click too, not just right — at that point the stub is the only door.
    await stub.trigger('click')
    expect(menuRow('Show all')).toBeTruthy()

    menuRow('Show all')!.click()
    await nextTick()
    expect(wrapper!.find('[aria-label="Close widget"]').exists()).toBe(true)
  })

  it('collapses the hover actions at rest so the title can use the bar', async () => {
    const wrapper = await mount({ title: 'A very long widget title' })
    const cluster = wrapper.find('.header-hover-actions')
    expect(cluster.exists()).toBe(true)
    // `display: none` — not opacity / max-width. Those still counted in the
    // parent's min-content and left "M.." in a header that was mostly empty.
    expect(cluster.classes()).toContain('hidden')
    expect(cluster.classes()).toContain('group-hover:flex')
    expect(wrapper.get('span').text()).toBe('A very long widget title')
    expect(wrapper.get('span').classes()).toContain('truncate')
  })

  it('keeps a hamburger overflow menu for narrow bars', async () => {
    const wrapper = await mount()
    const trigger = wrapper.find('[aria-label="Widget actions"]')
    expect(trigger.exists()).toBe(true)
    expect(wrapper.find('.header-actions-menu').exists()).toBe(true)

    await trigger.trigger('click')
    await nextTick()

    expect(document.body.textContent).toContain('Actions')
    expect(document.body.textContent).toContain('Window')
    expect(document.body.textContent).toContain('Rerender')
    expect(document.body.textContent).toContain('Close widget')
    // The editor tabs moved to the widget's hover footer — not here, not even
    // as a flyout. Chat alone stays, as a plain row.
    expect(menuRow('Editor')).toBeUndefined()
    expect(menuRow('Code')).toBeUndefined()
    expect(menuRow('Chat')).toBeTruthy()
  })

  it('saves the widget to the library from the overflow menu', async () => {
    const wrapper = await mount({ title: 'Markets' })
    await wrapper.find('[aria-label="Widget actions"]').trigger('click')
    await nextTick()

    menuRow('Save to library')!.click()
    await nextTick()

    expect(saveToLibrary).toHaveBeenCalledWith('w1', 'Markets')
  })

  // A website, phone or photo starter has no versions to keep.
  it('offers no library save for a starter that is not a program', async () => {
    useWidgetContentKinds().set('w1', { kind: 'website', editor: 'embed' })
    const wrapper = await mount()
    await wrapper.find('[aria-label="Widget actions"]').trigger('click')
    await nextTick()

    expect(menuRow('Save to library')).toBeUndefined()
  })

  it('running an overflow row emits the same action as the icon', async () => {
    const wrapper = await mount()
    await wrapper.find('[aria-label="Widget actions"]').trigger('click')
    await nextTick()

    menuRow('Rerender')!.click()
    await nextTick()

    const header = wrapper.findComponent(Header)
    expect(header.emitted('rerender')).toBeTruthy()
  })

  it('keeps the stop-recording control out of the hidden set', async () => {
    // `capture` hidden must not strip a take in progress of its stop button —
    // that control is live state, not chrome.
    const items = useWidgetHeaderItems()
    items.toggle('capture')
    await mount()

    expect(items.isVisible('capture')).toBe(false)
    // Idle: the camera is gone, and the bar still has its other controls.
    expect(wrapper!.find('[aria-label="Close widget"]').exists()).toBe(true)
  })
})

// Chat is the one editor tab that stayed in the bar (the rest live in the footer).
describe('DashboardWidgetBoxHeader chat button', () => {
  beforeEach(() => {
    useWidgetView().set('w1', 'ui')
    useWidgetEditorTab().clear('w1')
  })

  it('leads the hover controls and opens the chat', async () => {
    await mount()
    const chat = wrapper!.find('.header-hover-actions [aria-label="Chat"]')
    expect(chat.exists()).toBe(true)
    // First of the controls, before capture.
    expect(wrapper!.find('.header-hover-actions button').attributes('aria-label')).toBe('Chat')
    await chat.trigger('click')
    expect(useWidgetView().get('w1')).toBe('prompt')
    expect(useWidgetEditorTab().get('w1')).toBe('prompt')
  })

  it('is marked while the chat is open, and takes you back to the widget', async () => {
    useWidgetView().set('w1', 'prompt')
    useWidgetEditorTab().set('w1', 'prompt')
    await mount({ isPrompt: true })
    const chat = wrapper!.findAllComponents({ name: 'UButton' }).find(b => b.attributes('aria-label') === 'Chat')!
    expect(chat.props('color')).toBe('primary')
    expect(chat.props('variant')).toBe('soft')
    await chat.trigger('click')
    expect(useWidgetView().get('w1')).toBe('ui')
  })

  it('is not marked while another tab is open', async () => {
    useWidgetView().set('w1', 'prompt')
    useWidgetEditorTab().set('w1', 'code')
    await mount({ isPrompt: true })
    const chat = wrapper!.findAllComponents({ name: 'UButton' }).find(b => b.attributes('aria-label') === 'Chat')!
    expect(chat.props('variant')).toBe('ghost')
  })

  it('is absent on a locked widget, and has its own row in the chrome menu', async () => {
    await mount({ isLocked: true })
    expect(wrapper!.find('[aria-label="Chat"]').exists()).toBe(false)
    wrapper!.unmount()

    await mount()
    await wrapper!.find('[aria-label="Close widget"]').trigger('contextmenu')
    menuRow('Chat')!.click()
    await nextTick()
    expect(wrapper!.find('.header-hover-actions [aria-label="Chat"]').exists()).toBe(false)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({ chat: true })
  })
})

// Chat only where there is a program to talk about. A starter's edit view is its own
// editor, so the button opens that and says so; a photo / camera / desktop / empty widget
// has none, so no button — except while that view is open, as the way back.
describe('DashboardWidgetBoxHeader edit button by widget kind', () => {
  const kinds = () => useWidgetContentKinds()
  const button = () => wrapper!.find('.header-hover-actions button')

  beforeEach(() => {
    useWidgetView().set('w1', 'ui')
    useWidgetEditorTab().clear('w1')
  })

  it('is absent on a photo, and from the overflow menu too', async () => {
    kinds().set('w1', { kind: 'image', editor: null })
    await mount()
    expect(wrapper!.find('[aria-label="Chat"]').exists()).toBe(false)
    expect(button().attributes('aria-label')).not.toBe('Chat')
    await wrapper!.find('[aria-label="Widget actions"]').trigger('click')
    await nextTick()
    expect(menuRow('Chat')).toBeUndefined()
  })

  it('is absent until the widget\'s code is known', async () => {
    kinds().set('w1', null)
    await mount()
    expect(wrapper!.find('[aria-label="Chat"]').exists()).toBe(false)
  })

  it('stays while the builder is open on a photo, as the way back', async () => {
    kinds().set('w1', { kind: 'image', editor: null })
    useWidgetView().set('w1', 'prompt')
    useWidgetEditorTab().set('w1', 'prompt')
    await mount({ isPrompt: true })
    const chat = wrapper!.find('.header-hover-actions [aria-label="Chat"]')
    expect(chat.exists()).toBe(true)
    await chat.trigger('click')
    expect(useWidgetView().get('w1')).toBe('ui')
  })

  it.each([
    ['website', 'embed', 'Website address'],
    ['file', 'file', 'Edit file'],
    ['phone', 'phone', 'Phone settings']
  ] as const)('on a %s it opens that widget\'s own editor', async (kind, editor, label) => {
    kinds().set('w1', { kind, editor })
    await mount()
    expect(button().attributes('aria-label')).toBe(label)
    await button().trigger('click')
    expect(useWidgetView().get('w1')).toBe('prompt')
  })
})
