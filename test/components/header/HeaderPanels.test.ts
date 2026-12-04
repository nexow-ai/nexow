import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import HeaderPanels from '~/components/header/HeaderPanels.vue'

// The Account toggle is the one button on the strip that is about a PERSON:
// it holds the right corner, cannot be dragged out of it, and shows the
// signed-in account's picture instead of the generic user icon.

const isAuthenticated = ref(false)
const profile = ref<{ avatar_url: string | null; display_name: string | null; username: string | null } | null>(null)
mockNuxtImport('useAuth', () => () => ({ isAuthenticated, profile, userId: ref('uid-1') }))

function toggleIds(wrapper: { findAll: (sel: string) => { attributes: (n: string) => string | undefined }[] }): string[] {
  return wrapper.findAll('[data-panel-toggle]').map(el => el.attributes('data-panel-toggle') ?? '')
}

describe('HeaderPanels — the Account toggle', () => {
  beforeEach(() => {
    useState<string[]>('nexow-panels-order').value = []
    useState<Record<string, boolean>>('nexow-panels-hidden').value = {}
    isAuthenticated.value = false
    profile.value = null
  })

  it('sits at the right end of the strip, even under a saved order that put it first', async () => {
    useState<string[]>('nexow-panels-order').value = ['account', 'settings', 'library']
    const wrapper = await mountSuspended(HeaderPanels)
    const ids = toggleIds(wrapper)
    expect(ids.at(-1)).toBe('account')
    expect(ids.slice(0, 2)).toEqual(['settings', 'library'])
  })

  it('shows the generic user icon while signed out', async () => {
    const wrapper = await mountSuspended(HeaderPanels)
    const account = wrapper.find('[data-panel-toggle="account"]')
    expect(account.find('img').exists()).toBe(false)
    expect(account.find('[name="i-lucide-circle-user"]').exists()).toBe(true)
  })

  it('wears the signed-in account’s picture instead of the icon', async () => {
    isAuthenticated.value = true
    profile.value = { avatar_url: 'https://cdn.test/me.png', display_name: 'Alex', username: 'alex' }
    const wrapper = await mountSuspended(HeaderPanels)
    const account = wrapper.find('[data-panel-toggle="account"]')
    const img = account.find('img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('https://cdn.test/me.png')
    expect(img.attributes('alt')).toBe('Alex')
    expect(account.find('[name="i-lucide-circle-user"]').exists()).toBe(false)
  })

  it('falls back to initials when the account has no picture yet', async () => {
    isAuthenticated.value = true
    profile.value = { avatar_url: null, display_name: 'Alex Colls', username: 'alex' }
    const wrapper = await mountSuspended(HeaderPanels)
    const account = wrapper.find('[data-panel-toggle="account"]')
    expect(account.find('img').exists()).toBe(false)
    expect(account.text()).toContain('AC')
    expect(account.find('[name="i-lucide-circle-user"]').exists()).toBe(false)
  })

  it('follows an account switch live', async () => {
    isAuthenticated.value = true
    profile.value = { avatar_url: 'https://cdn.test/a.png', display_name: 'A', username: 'a' }
    const wrapper = await mountSuspended(HeaderPanels)
    profile.value = { avatar_url: 'https://cdn.test/b.png', display_name: 'B', username: 'b' }
    await nextTick()
    expect(wrapper.find('[data-panel-toggle="account"] img').attributes('src')).toBe('https://cdn.test/b.png')
  })

  it('still opens the account panel on click', async () => {
    isAuthenticated.value = true
    profile.value = { avatar_url: 'https://cdn.test/me.png', display_name: 'Alex', username: 'alex' }
    const { accountOpen } = useAccount()
    accountOpen.value = false
    const wrapper = await mountSuspended(HeaderPanels)
    await wrapper.find('[data-panel-toggle="account"] button').trigger('click')
    expect(accountOpen.value).toBe(true)
    accountOpen.value = false
  })
})

// Widget panels ("Turn into panel") are the only rows the user can REMOVE from the
// panels menu: a cross at the right of the row, on its own button so it never
// toggles the panel. Built-in panels can be hidden, never removed.
describe('HeaderPanels — removing a widget panel from the menu', () => {
  const PANEL = { id: 'custom:p1', widgetId: 'fork-1', sourceWidgetId: 'src-1', title: 'Race finder', icon: 'i-lucide-gauge', createdAt: 1, updatedAt: 1 }
  type Def = typeof PANEL & { removed?: boolean }
  const catalog = () => useState<Def[]>('nexow-custom-panels')
  const openMap = () => useState<Record<string, boolean>>('nexow-custom-panels-open')
  const rows = () => [...document.body.querySelectorAll<HTMLElement>('[data-panel-row]')]
  const cross = (id: string) => document.body.querySelector<HTMLButtonElement>(`[data-panel-row="${id}"] .panel-row-remove`)

  beforeEach(() => {
    localStorage.clear()
    document.body.querySelectorAll('[data-panel-row]').forEach(n => n.remove())
    useState<string[]>('nexow-panels-order').value = []
    catalog().value = [{ ...PANEL }]
    openMap().value = {}
    // Every button hidden: the strip is one trigger whose popover lists all panels.
    useState<Record<string, boolean>>('nexow-panels-hidden').value = Object.fromEntries(
      ['copilot', 'account', 'community', 'marketplace', 'library', 'connectors', 'settings', PANEL.id].map(id => [id, true])
    )
  })

  async function openList() {
    const wrapper = await mountSuspended(HeaderPanels, { attachTo: document.body })
    await wrapper.find('button').trigger('click')
    await nextTick()
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0))
    return wrapper
  }

  it('offers the cross on widget panels only, with a translated name', async () => {
    const wrapper = await openList()
    expect(rows().length).toBe(8)
    expect(document.body.querySelectorAll('.panel-row-remove')).toHaveLength(1)
    expect(cross(PANEL.id)!.getAttribute('aria-label')).toBe('Remove panel: Race finder')
    expect(cross('settings')).toBeNull()
    // A real, focusable button beside the row (not nested in it): keyboard reaches it.
    expect(cross(PANEL.id)!.tagName).toBe('BUTTON')
    expect(cross(PANEL.id)!.closest('button button')).toBeNull()
    wrapper.unmount()
  })

  it('removes the panel from the list, closes it, and keeps the widget', async () => {
    openMap().value = { [PANEL.id]: true }
    const wrapper = await openList()
    cross(PANEL.id)!.click()
    await nextTick()

    expect(rows().some(r => r.dataset.panelRow === PANEL.id)).toBe(false)
    expect(openMap().value[PANEL.id]).toBeFalsy()
    // Flagged, not deleted: the fork record is kept and the panel can be restored.
    expect(catalog().value).toEqual([expect.objectContaining({ id: PANEL.id, widgetId: 'fork-1', removed: true })])
    expect(JSON.parse(localStorage.getItem('nexow-custom-panel-p1')!).removed).toBe(true)
    wrapper.unmount()
  })

  it('does not run the row\'s own click', async () => {
    const wrapper = await openList()
    cross(PANEL.id)!.click()
    await nextTick()
    // The row toggles the panel open; the cross must not have.
    expect(openMap().value[PANEL.id]).toBeFalsy()
    wrapper.unmount()
  })

  it('offers the same cross in the right-click menu, on the widget panel\'s row', async () => {
    const wrapper = await mountSuspended(HeaderPanels, { attachTo: document.body })
    await wrapper.find('button').trigger('contextmenu')
    await nextTick()
    const actions = [...document.body.querySelectorAll<HTMLButtonElement>('[data-row-action]')]
    // The menu's open state is shared by scope, so strips left mounted by the cases
    // above each render it too: one cross per menu, always on the widget panel's row.
    const menus = document.body.querySelectorAll('[role="menu"]').length
    expect(actions.length).toBeGreaterThan(0)
    expect(actions).toHaveLength(menus)
    for (const a of actions) expect(a.getAttribute('aria-label')).toBe('Remove panel: Race finder')
    actions.at(-1)!.click()
    await nextTick()
    expect(catalog().value[0]!.removed).toBe(true)
    useScopedOverlayContextMenu('header-panels').close()
    wrapper.unmount()
  })
})

describe('HeaderPanels — the right-click menu', () => {
  // The header's own Search and Pages buttons hide from the panel buttons' menu,
  // into the same hidden map (ids no panel uses).
  it('hides and shows the Search and Pages buttons', async () => {
    const hidden = useState<Record<string, boolean>>('nexow-panels-hidden')
    hidden.value = {}
    const wrapper = await mountSuspended(HeaderPanels, { attachTo: document.body })
    await wrapper.find('button').trigger('contextmenu')
    await nextTick()
    const item = (label: string) => [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')]
      .filter(el => el.textContent?.includes(label)).at(-1)
    item('Find a widget')!.click()
    await nextTick()
    expect(hidden.value.search).toBe(true)
    await wrapper.find('button').trigger('contextmenu')
    await nextTick()
    item('Pages')!.click()
    await nextTick()
    expect(hidden.value).toEqual({ search: true, pages: true })
    useScopedOverlayContextMenu('header-panels').close()
    hidden.value = {}
    wrapper.unmount()
  })
})

