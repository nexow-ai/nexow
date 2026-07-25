import { describe, it, expect } from 'vitest'
import { reactive } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import HeaderToolbar from '~/components/header/HeaderToolbar.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'

// The toolbar's color-mode action goes through useAppearance's toggleMode, which
// reads `colorMode.value` and writes `colorMode.preference`. The real
// `useColorMode` drives @nuxtjs/color-mode internals (e.g. removeColorScheme)
// that aren't available under happy-dom, so a real toggle click throws. Mock it
// with a minimal reactive stand-in that honours value/preference so clicking is
// safe and the assertion stays real.
const colorModeState = reactive({ value: 'light', preference: 'light' })
mockNuxtImport('useColorMode', () => () => colorModeState)

// HeaderToolbar is the fast-action strip that lives in the free-floating dock
// (HeaderToolbarDock). Every action is visible by default, and at stage 0 the
// buttons render inline (not merged into the collapse popover).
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
