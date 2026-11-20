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

  it('in the shell an entry is the panel’s page, never its side panel', async () => {
    const nav = await mountSuspended(ShellNav)
    for (const a of PANEL_ACTIONS.filter(a => a.path)) {
      const link = nav.find(`[data-shell-nav="${a.id}"]`)
      expect(link.element.tagName, a.id).toBe('A')
      expect(link.attributes('href'), a.id).toBe(a.path)
    }
    await nav.find('[data-shell-nav="copilot"]').trigger('click')
    expect(usePanelBehavior().isPanelOpen('copilot')).toBe(false)
    expect(openAuth).not.toHaveBeenCalled()
  })

  it('signed out, the entries still lead to the pages (each one invites to sign in)', async () => {
    isAuthenticated.value = false
    const nav = await mountSuspended(ShellNav)
    expect(nav.find('[data-shell-nav="settings"]').attributes('href')).toBe('/settings')
    await nav.find('[data-shell-nav="settings"]').trigger('click')
    expect(openAuth).not.toHaveBeenCalled()
  })

  it('a panel without a page (a custom panel) is left to the canvas', async () => {
    const nav = await mountSuspended(ShellNav)
    const ids = navIds(nav)
    for (const id of ids) expect(PANEL_ACTIONS.find(a => a.id === id)?.path, id).toBeTruthy()
  })

  it('tells the page it was used, so the phone menu can close', async () => {
    const nav = await mountSuspended(ShellNav, { props: { mode: 'list' } })
    await nav.find('[data-shell-nav="settings"]').trigger('click')
    expect(nav.emitted('select')).toHaveLength(1)
  })
})
