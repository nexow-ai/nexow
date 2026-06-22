import { describe, it, expect } from 'vitest'
import { reactive } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import AppHeader from '~/components/AppHeader.vue'
import { useDashboards } from '~/composables/useDashboards'
import { useWidgetLibrary } from '~/composables/useWidgetLibrary'

// AppHeader's color-mode toggle reads `colorMode.value` and writes
// `colorMode.preference`. The real `useColorMode` drives @nuxtjs/color-mode
// internals (e.g. removeColorScheme) that aren't available under happy-dom, so a
// real toggle click throws. Mock it with a minimal reactive stand-in that
// honours value/preference so clicking is safe and the assertion stays real.
const colorModeState = reactive({ value: 'light', preference: 'light' })
mockNuxtImport('useColorMode', () => () => colorModeState)

// AppHeader composes the brand image, ScreenTabs, the connectors menu, an
// 'Add widget' button, the color-mode toggle and the library toggle button.
describe('AppHeader', () => {
  it('renders the brand image and the screen tabs', async () => {
    const wrapper = await mountSuspended(AppHeader)
    // UColorModeImage resolves to an <img> with the Nexow alt text.
    expect(wrapper.find('img[alt="Nexow"]').exists()).toBe(true)
    // ScreenTabs is embedded — its default screen name shows through.
    expect(wrapper.text()).toContain('Screen 1')
  })

  it('renders the Add widget button and adds a widget when clicked', async () => {
    const { activeDashboard } = useDashboards()
    const before = activeDashboard.value?.widgets.length ?? 0

    const wrapper = await mountSuspended(AppHeader)
    const addBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('Add widget'))
    expect(addBtn).toBeTruthy()

    await addBtn!.trigger('click')
    expect(activeDashboard.value?.widgets.length).toBe(before + 1)
  })

  it('toggles the shared libraryOpen state via the library button', async () => {
    const { libraryOpen } = useWidgetLibrary()
    libraryOpen.value = false

    const wrapper = await mountSuspended(AppHeader)
    const libBtn = wrapper.find('button[aria-label="Widget library"]')
    expect(libBtn.exists()).toBe(true)

    await libBtn.trigger('click')
    expect(libraryOpen.value).toBe(true)

    await libBtn.trigger('click')
    expect(libraryOpen.value).toBe(false)
  })

  it('exposes a color-mode toggle button that flips the preference', async () => {
    colorModeState.value = 'light'
    colorModeState.preference = 'light'

    const wrapper = await mountSuspended(AppHeader)
    const toggle = wrapper.find('button[aria-label="Toggle color mode"]')
    expect(toggle.exists()).toBe(true)

    // Clicking flips the preference light -> dark via the isDark setter.
    await toggle.trigger('click')
    expect(colorModeState.preference).toBe('dark')
  })
})
