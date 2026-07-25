import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import HeaderBar from '~/components/header/HeaderBar.vue'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'

// HeaderBar composes the brand image, ScreenTabs and the sidebar panel toggles.
// The fast-action strip (add widget, color mode, …) moved to the free-floating
// dock toolbar — see HeaderToolbar.test.ts.
describe('HeaderBar', () => {
  it('renders the brand and the screen tabs', async () => {
    const wrapper = await mountSuspended(HeaderBar)
    expect(wrapper.find('header .flex.shrink-0.items-center').exists()).toBe(true)
    // ScreenTabs is embedded — its default screen name shows through.
    expect(wrapper.text()).toContain('Screen 1')
  })

  it('toggles the shared libraryOpen state via the library button', async () => {
    const { libraryOpen } = useWidgetLibrary()
    libraryOpen.value = false

    const wrapper = await mountSuspended(HeaderBar)
    const libBtn = wrapper.find('button[aria-label="Widgets"]')
    expect(libBtn.exists()).toBe(true)

    await libBtn.trigger('click')
    expect(libraryOpen.value).toBe(true)

    await libBtn.trigger('click')
    expect(libraryOpen.value).toBe(false)
  })
})
