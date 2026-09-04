import { describe, it, expect } from 'vitest'
import { nextTick, reactive } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import HeaderToolbar from '~/components/header/HeaderToolbar.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useQuickInsert } from '~/composables/ui-chrome/useQuickInsert'
import { useWidgetRerender } from '~/composables/widgets/useWidgetRerender'

// The toolbar's color-mode action goes through useAppearance's toggleMode, which
// reads `colorMode.value` and writes `colorMode.preference`. The real
// `useColorMode` drives @nuxtjs/color-mode internals (e.g. removeColorScheme)
// that aren't available under happy-dom, so a real toggle click throws. Mock it
// with a minimal reactive stand-in that honours value/preference so clicking is
// safe and the assertion stays real.
const colorModeState = reactive({ value: 'light', preference: 'light' })
mockNuxtImport('useColorMode', () => () => colorModeState)

// HeaderToolbar is the fast-action strip that lives in the free-floating dock
// (HeaderToolbarDock). Every action is visible by default and always renders
// inline — the dock's show/hide menu controls density, not header collapse.
describe('HeaderToolbar', () => {
  it('renders the Add widget button and adds a widget when clicked', async () => {
    const { activeDashboard } = useDashboards()
    const before = activeDashboard.value?.widgets.length ?? 0

    const wrapper = await mountSuspended(HeaderToolbar)
    const addBtn = wrapper.find('button[aria-label="Add widget"]')
    expect(addBtn.exists()).toBe(true)

    await addBtn.trigger('click')
    expect(activeDashboard.value?.widgets.length).toBe(before + 1)
  })

  it('offers the layout tool, disabled until the screen has boxes to arrange', async () => {
    const { addDashboard, addWidget, setActive, setCanvasSize } = useDashboards()
    setCanvasSize(1440, 800)
    const screen = addDashboard()
    setActive(screen.id)

    const wrapper = await mountSuspended(HeaderToolbar)
    const button = () => wrapper.find('button[aria-label="Arrange layout"]')
    expect(button().exists()).toBe(true)
    // Nothing on the screen yet → nothing to arrange.
    expect(button().attributes('disabled')).toBeDefined()

    addWidget(screen.id)
    addWidget(screen.id)
    await nextTick()
    expect(button().attributes('disabled')).toBeUndefined()
  })

  it('toggles the quick-insert flash from its own button', async () => {
    const quick = useQuickInsert()
    quick.hide()

    const wrapper = await mountSuspended(HeaderToolbar)
    const button = () => wrapper.find('button[aria-label="Quick insert"]')
    expect(button().exists()).toBe(true)

    await button().trigger('click')
    expect(quick.visible.value).toBe(true)

    // Pressing again takes it back down (the canvas overlay covers the toolbar,
    // but the toggle is what the keyboard/AT path reaches).
    await button().trigger('click')
    expect(quick.visible.value).toBe(false)
  })

  it('refreshes every widget on the active screen', async () => {
    const { addDashboard, addWidget, setActive, setCanvasSize } = useDashboards()
    const { rev } = useWidgetRerender()
    setCanvasSize(1440, 800)
    const screen = addDashboard()
    setActive(screen.id)
    const first = addWidget(screen.id)!
    const second = addWidget(screen.id)!
    const beforeFirst = rev(first)
    const beforeSecond = rev(second)

    const wrapper = await mountSuspended(HeaderToolbar)
    const button = () => wrapper.find('button[aria-label="Refresh all"]')
    expect(button().exists()).toBe(true)
    expect(button().attributes('disabled')).toBeUndefined()

    await button().trigger('click')
    expect(rev(first)).toBe(beforeFirst + 1)
    expect(rev(second)).toBe(beforeSecond + 1)
  })

  it('disables refresh-all when the screen has no widgets', async () => {
    const { addDashboard, setActive, setCanvasSize } = useDashboards()
    setCanvasSize(1440, 800)
    const screen = addDashboard()
    setActive(screen.id)

    const wrapper = await mountSuspended(HeaderToolbar)
    const button = wrapper.find('button[aria-label="Refresh all"]')
    expect(button.exists()).toBe(true)
    expect(button.attributes('disabled')).toBeDefined()
  })

  it('exposes a color-mode toggle button that flips the preference', async () => {
    colorModeState.value = 'light'
    colorModeState.preference = 'light'

    const wrapper = await mountSuspended(HeaderToolbar)
    const toggle = wrapper.find('button[aria-label="Toggle color mode"]')
    expect(toggle.exists()).toBe(true)

    // Clicking flips the preference light -> dark via useAppearance.toggleMode.
    await toggle.trigger('click')
    expect(colorModeState.preference).toBe('dark')
  })
})
