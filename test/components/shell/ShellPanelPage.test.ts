import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'
import { PANEL_PAGES, SHORTCUT_PAGES, pagePathForDeepLink, panelPagePath, resolvePageTab } from '~/composables/ui-chrome/panelPages'
import { SHORTCUT_DEFS } from '~/composables/shortcuts/useShortcutConfig'

// The panels as pages of the app shell. What is pinned here: every page is named by
// the catalogue (one source for the canvas strip, the shell navigation and the
// routes), each has a route file, its tab lives in the URL, and a page and its side
// panel are one state — the page is the panel's own component, not a copy.

const PAGES = ['copilot', 'library', 'connectors', 'settings', 'account'] as const

describe('panel pages — the catalogue is the one source', () => {
  it('every panel page has a path in PANEL_ACTIONS and a route file under that path', () => {
    for (const id of PAGES) {
      const path = panelPagePath(id)
      expect(path, id).toMatch(/^\/[a-z]+$/)
      expect(PANEL_PAGES[id], id).toBeTruthy()
      expect(existsSync(join(process.cwd(), 'app/pages', path!.slice(1), '[[tab]].vue')), `${id} → ${path}`).toBe(true)
    }
  })

  it('no two panels share a path, and every catalogue path is a page or Community', () => {
    const paths = PANEL_ACTIONS.filter(a => a.path).map(a => a.path)
    expect(new Set(paths).size).toBe(paths.length)
    for (const a of PANEL_ACTIONS.filter(a => a.path)) {
      if (a.id === 'community') continue
      expect(PANEL_PAGES[a.id], a.id).toBeTruthy()
    }
  })

  it('every panel shortcut has a page to land on in the shell', () => {
    // toggle-panel-full maximizes or restores whichever panel is open: it opens no panel
    // of its own, so it has no page to land on.
    const toggles = SHORTCUT_DEFS.filter(d => d.group === 'Panels' && d.id.startsWith('toggle-') && d.id !== 'toggle-panel-full').map(d => d.id)
    expect(toggles.length).toBeGreaterThan(0)
    for (const id of toggles) expect(SHORTCUT_PAGES[id], id).toMatch(/^\//)
  })
})

describe('panel pages — the tab in the address bar', () => {
  const settings = PANEL_PAGES.settings!

  it('a valid tab in the URL is the tab shown, and stays in the URL', () => {
    expect(resolvePageTab(settings, '/settings', 'themes', 'general')).toEqual({ tab: 'themes', path: '/settings/themes' })
  })

  it('a bare path keeps the tab the panel was on, and writes it', () => {
    expect(resolvePageTab(settings, '/settings', undefined, 'shortcuts')).toEqual({ tab: null, path: '/settings/shortcuts' })
  })

  it('an unknown tab falls back to the panel’s tab instead of a blank page', () => {
    expect(resolvePageTab(settings, '/settings', 'nope', 'general')).toEqual({ tab: null, path: '/settings/general' })
    expect(resolvePageTab(settings, '/settings', 'nope', 'not-a-tab')).toEqual({ tab: null, path: '/settings' })
  })

  it('each page accepts its own panel’s tabs and no other', () => {
    expect(PANEL_PAGES.copilot!.isTab('kwami')).toBe(true)
    expect(PANEL_PAGES.account!.isTab('usage')).toBe(true)
    // The Marketplace is a Widgets tab (2026-12-06), so it has no page of its own.
    expect(PANEL_PAGES.marketplace).toBeUndefined()
    expect(PANEL_PAGES.library!.isTab('marketplace')).toBe(true)
    expect(PANEL_PAGES.library!.isTab('apps')).toBe(false)
    expect(PANEL_PAGES.library!.isTab('screens')).toBe(true)
    expect(PANEL_PAGES.connectors!.isTab('ai')).toBe(true)
    expect(PANEL_PAGES.settings!.isTab('kwami')).toBe(false)
  })
})

describe('panel pages — one state with the side panel', () => {
  beforeEach(() => {
    useCopilotPanel().copilotTab.value = 'chat'
    useSettings().settingsTab.value = 'general'
  })

  it('the page reads and writes the very state the Copilot side panel shows', () => {
    const pageTab = PANEL_PAGES.copilot!.tab()
    pageTab.value = 'history'
    expect(useCopilotPanel().copilotTab.value).toBe('history')
    useCopilotPanel().copilotTab.value = 'skills'
    expect(pageTab.value).toBe('skills')
  })

  it('a Settings tab picked on the page is the tab the side panel opens on', () => {
    const pageTab = PANEL_PAGES.settings!.tab()
    pageTab.value = 'themes'
    expect(useSettings().settingsTab.value).toBe('themes')
  })

})

describe('panel pages — the old panel links, landing in the shell', () => {
  it('a panel key goes to the panel’s page, on the tab it names', () => {
    expect(pagePathForDeepLink({ copilot: 'kwami' })?.path).toBe('/copilot/kwami')
    expect(pagePathForDeepLink({ settings: 'themes' })?.path).toBe('/settings/themes')
    expect(pagePathForDeepLink({ account: 'plans' })?.path).toBe('/account/plans')
    expect(pagePathForDeepLink({ library: 'screens' })?.path).toBe('/widgets/screens')
    expect(pagePathForDeepLink({ marketplace: '' })?.path).toBe('/widgets/marketplace')
    expect(pagePathForDeepLink({ marketplace: 'theme', q: 'binance' })?.path).toBe('/widgets/marketplace')
    expect(pagePathForDeepLink({ connectors: 'ai' })?.path).toBe('/connectors/ai')
  })

  it('the legacy forms are read by the canvas’s own parser', () => {
    expect(pagePathForDeepLink({ panel: 'settings', tab: 'themes' })?.path).toBe('/settings/themes')
    expect(pagePathForDeepLink({ kwami: '' })?.path).toBe('/copilot/kwami')
    expect(pagePathForDeepLink({ themes: '' })?.path).toBe('/settings/themes')
  })

  it('a sub-view that is not a tab (a venue, a search) lands on the bare page', () => {
    expect(pagePathForDeepLink({ connectors: 'binance' })?.path).toBe('/connectors')
  })

  it('keeps the rest of the query, and ignores what is not a panel page', () => {
    expect(pagePathForDeepLink({ settings: 'themes', utm: 'mail' })?.query).toEqual({ utm: 'mail' })
    expect(pagePathForDeepLink({ community: '' })).toBeNull()
    expect(pagePathForDeepLink({ post: 'abc' })).toBeNull()
    expect(pagePathForDeepLink({})).toBeNull()
  })
})
