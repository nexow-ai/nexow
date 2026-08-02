import { describe, it, expect } from 'vitest'
import { nextTick, reactive } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import HeaderToolbar from '~/components/header/HeaderToolbar.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useInsertWebModal } from '~/composables/ui-chrome/useInsertWebModal'
import { setPremiumTier } from '~/billing/entitlements'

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

  it('offers Insert web page at every tier, and opens the dialog rather than creating a box', async () => {
    // Visible even to an account that can't have one: the dialog is where the plan is
    // explained, so hiding the button would only make the feature undiscoverable.
    // It creates nothing on click — a web element needs a URL first.
    setPremiumTier('free')
    const { activeDashboard } = useDashboards()
    const { open } = useInsertWebModal()
    open.value = false
    const before = activeDashboard.value?.widgets.length ?? 0

    const wrapper = await mountSuspended(HeaderToolbar)
    const webBtn = wrapper.find('button[aria-label="Insert web page"]')
    expect(webBtn.exists()).toBe(true)

    await webBtn.trigger('click')
    expect(open.value).toBe(true)
    expect(activeDashboard.value?.widgets.length).toBe(before)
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
