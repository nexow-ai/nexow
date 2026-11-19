import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ShellNav from '~/components/shell/Nav.vue'
import HeaderPanels from '~/components/header/HeaderPanels.vue'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'

// The app shell's navigation (the community feed, a public profile) and the canvas
// header strip are ONE list. What this file pins: whatever the strip shows, in
// whatever order, with whatever is hidden, the shell shows the same — because both
// read usePanelButtons, and neither names a panel of its own.

const isAuthenticated = ref(true)
const profile = ref<{ avatar_url: string | null; display_name: string | null; username: string | null } | null>(null)
mockNuxtImport('useAuth', () => () => ({ isAuthenticated, profile, userId: ref('uid-1') }))

const openAuth = vi.fn()
mockNuxtImport('useAuthModal', () => () => ({ openAuth }))

const navigateTo = vi.fn()
mockNuxtImport('navigateTo', () => (...args: unknown[]) => navigateTo(...args))

interface Wrapper {
  findAll: (selector: string) => Array<{ attributes: (name: string) => string | undefined }>
}

function navIds(wrapper: Wrapper): string[] {
  return wrapper.findAll('[data-shell-nav]').map(el => el.attributes('data-shell-nav') ?? '')
}
function stripIds(wrapper: Wrapper): string[] {
  return wrapper.findAll('[data-panel-toggle]').map(el => el.attributes('data-panel-toggle') ?? '')
}
function navNames(wrapper: Wrapper): Record<string, string> {
  return Object.fromEntries(
    wrapper.findAll('[data-shell-nav]').map(el => [el.attributes('data-shell-nav') ?? '', el.attributes('aria-label') ?? ''])
  )
}

function closeEverything() {
  const { setPanelOpen } = usePanelBehavior()
  for (const a of PANEL_ACTIONS) setPanelOpen(a.id, false)
}

describe('ShellNav — the canvas panel strip, as a navigation column', () => {
  beforeEach(() => {
    useState<string[]>('nexow-panels-order').value = []
    useState<Record<string, boolean>>('nexow-panels-hidden').value = {}
    isAuthenticated.value = true
    profile.value = null
    openAuth.mockReset()
    navigateTo.mockReset()
    closeEverything()
  })

  it('lists the same panels as the header strip, in the same order, under the same names', async () => {
    const strip = await mountSuspended(HeaderPanels)
    const nav = await mountSuspended(ShellNav)
    expect(navIds(nav)).toEqual(stripIds(strip))
    expect(navIds(nav)).toEqual(expect.arrayContaining(['copilot', 'marketplace', 'connectors', 'settings', 'account']))
    // Each entry is named by the catalogue's own key — the one the strip's menu uses.
    const { t } = useNuxtApp().$i18n
    for (const a of PANEL_ACTIONS) expect(navNames(nav)[a.id], a.id).toBe(t(`header.${a.labelKey}`))
  })

  it('follows the strip when the user reorders it or hides a button', async () => {
    useState<string[]>('nexow-panels-order').value = ['settings', 'copilot', 'marketplace']
    useState<Record<string, boolean>>('nexow-panels-hidden').value = { library: true }
    const strip = await mountSuspended(HeaderPanels)
    const nav = await mountSuspended(ShellNav)
    expect(navIds(nav)).toEqual(stripIds(strip))
    expect(navIds(nav).slice(0, 3)).toEqual(['settings', 'copilot', 'marketplace'])
    expect(navIds(nav)).not.toContain('library')
    // The corner entry stays last, as it holds the strip's right end.
    expect(navIds(nav).at(-1)).toBe('account')

    // …and live: a button hidden from the strip's menu leaves the shell too.
    usePanels().toggle('connectors')
    await nextTick()
    expect(navIds(nav)).not.toContain('connectors')
    expect(navIds(nav)).toEqual(stripIds(strip))
  })

  it('neither surface names a panel itself: both read usePanelButtons', () => {
    const read = (path: string) => readFileSync(join(process.cwd(), 'app', path), 'utf8')
    for (const path of ['components/shell/Nav.vue', 'components/header/HeaderPanels.vue']) {
      const source = read(path)
      expect(source, path).toContain('usePanelButtons()')
      // No id → label map, no id → open flag: those live in the composable alone.
      expect(source, path).not.toMatch(/t\('header\.(copilot|marketplace|connectors|settings|account|library)'\)/)
      expect(source, path).not.toMatch(/(copilotOpen|marketplaceOpen|connectionsOpen|settingsOpen|accountOpen)\.value/)
    }
  })

  it('opens and closes the real panel: the same flag the canvas reads', async () => {
    const nav = await mountSuspended(ShellNav)
    const { copilotOpen } = useCopilotPanel()
    const { isPanelOpen } = usePanelBehavior()
    expect(copilotOpen.value).toBe(false)

    await nav.find('[data-shell-nav="copilot"]').trigger('click')
    expect(copilotOpen.value).toBe(true)
    expect(isPanelOpen('copilot')).toBe(true)
    expect(nav.find('[data-shell-nav="copilot"]').attributes('aria-pressed')).toBe('true')

    await nav.find('[data-shell-nav="copilot"]').trigger('click')
    expect(copilotOpen.value).toBe(false)
    expect(nav.find('[data-shell-nav="copilot"]').attributes('aria-pressed')).toBe('false')
    expect(openAuth).not.toHaveBeenCalled()
  })

  it('signed out, a panel entry opens the sign-in dialog and opens nothing', async () => {
    isAuthenticated.value = false
    const nav = await mountSuspended(ShellNav)
    for (const id of ['copilot', 'marketplace', 'connectors', 'settings', 'account']) {
      await nav.find(`[data-shell-nav="${id}"]`).trigger('click')
      expect(usePanelBehavior().isPanelOpen(id), id).toBe(false)
    }
    expect(openAuth).toHaveBeenCalledTimes(5)
    expect(openAuth).toHaveBeenCalledWith('email')
  })

  it('Community is a page here: the entry is a link, signed in or not, and opens no panel', async () => {
    isAuthenticated.value = false
    const nav = await mountSuspended(ShellNav)
    const community = nav.find('[data-shell-nav="community"]')
    expect(community.element.tagName).toBe('A')
    expect(community.attributes('href')).toBe('/community')
    await community.trigger('click')
    expect(navigateTo).toHaveBeenCalledWith('/community')
    expect(usePanelBehavior().isPanelOpen('community')).toBe(false)
    expect(openAuth).not.toHaveBeenCalled()
  })

  it('tells the page it was used, so the phone menu can close', async () => {
    const nav = await mountSuspended(ShellNav, { props: { mode: 'list' } })
    await nav.find('[data-shell-nav="settings"]').trigger('click')
    expect(nav.emitted('select')).toHaveLength(1)
  })
})
