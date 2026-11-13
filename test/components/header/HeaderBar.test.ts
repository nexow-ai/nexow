import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import HeaderBar from '~/components/header/HeaderBar.vue'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'
import { useWorkspaceRail } from '~/composables/ui-chrome/useWorkspaceRail'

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

  // The brand column is as wide as the rail below it, so the tab strip starts on
  // the rail's edge and the accent rule climbs straight out of it. That width is
  // the rail's own measurement now — its squares grow to fit a workspace name.
  it('holds a brand column as wide as the docked rail', async () => {
    const { railOpen, railAutoHide, reportRailWidth } = useWorkspaceRail()
    railOpen.value = true
    railAutoHide.value = false
    reportRailWidth(104)

    const wrapper = await mountSuspended(HeaderBar)
    const brand = () => wrapper.find('header .flex.shrink-0.items-center')
    expect(brand().attributes('style')).toContain('width: 104px')

    // Auto-hidden, the rail floats over the canvas and reserves nothing, so the
    // column goes back to the bare chrome square it holds when there is no rail.
    railAutoHide.value = true
    await nextTick()
    expect(brand().attributes('style') ?? '').not.toContain('104px')

    railAutoHide.value = false
    reportRailWidth(null)
  })

  // The rail is sized in rem, so the Compact density makes it 21px. A width floor at
  // the default 24px left the column 3px wider than the rail, and the accent rule —
  // drawn on the rail's real edge — ran that far short of where the tabs began.
  it('follows a docked rail narrower than the default chrome square', async () => {
    const { railOpen, railAutoHide, reportRailWidth } = useWorkspaceRail()
    railOpen.value = true
    railAutoHide.value = false
    reportRailWidth(21)

    const wrapper = await mountSuspended(HeaderBar)
    const brand = wrapper.find('header .flex.shrink-0.items-center')
    expect(brand.attributes('style')).toContain('width: 21px')

    reportRailWidth(null)
  })
})
