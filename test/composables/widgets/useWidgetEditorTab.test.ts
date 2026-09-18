import { describe, it, expect, beforeEach } from 'vitest'
import { useWidgetEditorTab, WIDGET_EDITOR_TABS, WIDGET_EDITOR_TAB_META } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetView } from '~/composables/widgets/useWidgetView'

describe('useWidgetEditorTab', () => {
  beforeEach(() => {
    useWidgetEditorTab().clear('a')
    useWidgetEditorTab().clear('b')
    useWidgetView().clear('a')
    useWidgetView().clear('b')
  })

  it('defaults to prompt and sets per widget', () => {
    const tabs = useWidgetEditorTab()
    expect(tabs.get('a')).toBe('prompt')

    tabs.set('a', 'code')
    expect(tabs.get('a')).toBe('code')
    expect(tabs.get('b')).toBe('prompt')
  })

  it('open enters the editor on that tab', () => {
    const tabs = useWidgetEditorTab()
    const view = useWidgetView()

    tabs.open('a', 'logs')
    expect(view.get('a')).toBe('prompt')
    expect(tabs.get('a')).toBe('logs')
  })

  it('open on the already-active tab returns to the running widget', () => {
    const tabs = useWidgetEditorTab()
    const view = useWidgetView()

    tabs.open('a', 'links')
    expect(view.get('a')).toBe('prompt')

    tabs.open('a', 'links')
    expect(view.get('a')).toBe('ui')
    expect(tabs.get('a')).toBe('links')
  })

  it('open on a different tab switches without leaving the editor', () => {
    const tabs = useWidgetEditorTab()
    const view = useWidgetView()

    tabs.open('a', 'prompt')
    tabs.open('a', 'code')
    expect(view.get('a')).toBe('prompt')
    expect(tabs.get('a')).toBe('code')
  })

  it('shares state across composable instances', () => {
    const a = useWidgetEditorTab()
    const b = useWidgetEditorTab()
    a.set('w1', 'links')
    expect(b.get('w1')).toBe('links')
  })

  it('docs sits immediately before code, with meta for the header buttons', () => {
    const order = [...WIDGET_EDITOR_TABS]
    expect(order.indexOf('docs')).toBe(order.indexOf('code') - 1)
    expect(WIDGET_EDITOR_TAB_META.docs).toMatchObject({ labelKey: 'widget.tabs.docs' })

    const tabs = useWidgetEditorTab()
    const view = useWidgetView()
    tabs.open('a', 'docs')
    expect(view.get('a')).toBe('prompt')
    expect(tabs.get('a')).toBe('docs')
    // Clicking the open tab again returns to the running widget (the shared toggle).
    tabs.open('a', 'docs')
    expect(view.get('a')).toBe('ui')
  })

  it('every tab in the strip has meta — a header button with no icon renders nothing', () => {
    for (const id of WIDGET_EDITOR_TABS) {
      expect(WIDGET_EDITOR_TAB_META[id]?.icon, id).toBeTruthy()
      expect(WIDGET_EDITOR_TAB_META[id]?.labelKey, id).toBeTruthy()
    }
  })

  it('stats is a first-class tab: last in the strip, with meta for the header buttons', () => {
    expect(WIDGET_EDITOR_TABS[WIDGET_EDITOR_TABS.length - 1]).toBe('stats')
    expect(WIDGET_EDITOR_TAB_META.stats).toMatchObject({ labelKey: 'widget.tabs.stats' })

    const tabs = useWidgetEditorTab()
    const view = useWidgetView()
    tabs.open('a', 'stats')
    expect(view.get('a')).toBe('prompt')
    expect(tabs.get('a')).toBe('stats')
  })
})
