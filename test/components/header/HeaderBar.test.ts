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

  // The way from the canvas to the app shell: a Pages menu that lists the shell's
  // own navigation, every entry a link to the panel's page.
  it('offers the pages of the app shell from the header', async () => {
    const wrapper = await mountSuspended(HeaderBar)
    const trigger = wrapper.find('[data-header-pages]')
    expect(trigger.exists()).toBe(true)
    expect(trigger.attributes('aria-label')).toBe('Pages')
    await trigger.trigger('click')
    await nextTick()
    const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-shell-nav]')]
    const byId = Object.fromEntries(links.map(a => [a.dataset.shellNav, a.getAttribute('href')]))
    expect(byId).toMatchObject({
      copilot: '/copilot',
      marketplace: '/marketplace',
      library: '/widgets',
      connectors: '/connectors',
      settings: '/settings',
      account: '/account'
    })
    wrapper.unmount()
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

  // Search and Pages hide from the panel buttons' right-click menu, through the same
  // synced hidden map the panel buttons use (ids no panel takes).
  it('drops the Search and Pages buttons the user hid', async () => {
    const hidden = useState<Record<string, boolean>>('nexow-panels-hidden')
    hidden.value = { search: true, pages: true }
    const wrapper = await mountSuspended(HeaderBar)
    expect(wrapper.find('[data-header-pages]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Find a widget"]').exists()).toBe(false)
    hidden.value = {}
    await nextTick()
    expect(wrapper.find('[data-header-pages]').exists()).toBe(true)
    wrapper.unmount()
  })

  // Theme layout: the bar docks to the bottom edge and reads right-to-left.
  it('moves to the bottom edge and mirrors when the theme says so', async () => {
    const { prefs } = useAppearance()
    const before = JSON.parse(JSON.stringify(prefs.value))
    prefs.value.headerPosition.desktop = 'bottom'
    prefs.value.headerDirection.desktop = 'rtl'
    const wrapper = await mountSuspended(HeaderBar)
    const header = wrapper.find('header')
    expect(header.classes()).toContain('bottom-0')
    expect(header.classes()).not.toContain('top-0')
    expect(header.find('div').classes()).toContain('flex-row-reverse')
    wrapper.unmount()
    prefs.value = before
  })
})
