import { describe, it, expect, vi, afterEach } from 'vitest'
import { config } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { ContextMenuItem } from '@nuxt/ui'
import WidgetContextMenu from '~/components/ui/ContextMenu.vue'

function makeItems(): ContextMenuItem[][] {
  return [
    [
      { label: 'Open', icon: 'i-lucide-folder', onSelect: vi.fn() },
      { label: 'Rename', icon: 'i-lucide-pencil', onSelect: vi.fn() }
    ],
    [{ label: 'Delete', icon: 'i-lucide-trash', color: 'error', onSelect: vi.fn() }]
  ]
}

const mounted: { unmount: () => void }[] = []

async function mountMenu(props: { open: boolean; x: number; y: number; items: ContextMenuItem[][] }) {
  const wrapper = await mountSuspended(WidgetContextMenu, {
    props,
    global: { stubs: config.global.stubs }
  })
  mounted.push(wrapper)
  return wrapper
}

function menuRoot(): HTMLElement {
  const backdrop = document.body.querySelector('div.fixed.inset-0.z-\\[100\\]')
  if (!backdrop) throw new Error('menu backdrop missing')
  const panel = backdrop.querySelector('div.absolute.min-w-44') as HTMLElement | null
  if (!panel) throw new Error('menu panel missing')
  return panel
}

function menuButtons() {
  return menuRoot().querySelectorAll('button')
}

afterEach(() => {
  for (const w of mounted.splice(0).reverse()) w.unmount()
  document.body.querySelectorAll('div.fixed.inset-0.z-\\[100\\]').forEach((n) => n.remove())
})

describe('WidgetContextMenu', () => {
  it('renders one button per item with its label when open', async () => {
    const items = makeItems()
    await mountMenu({ open: true, x: 10, y: 20, items })
    const buttons = menuButtons()
    expect(buttons).toHaveLength(4)
    expect(menuRoot().textContent).toContain('Delete')
    expect(menuRoot().textContent).toContain('Report a bug')
  })

  it('clicking an item calls onSelect and emits close', async () => {
    const items = makeItems()
    const wrapper = await mountMenu({ open: true, x: 0, y: 0, items })
    const buttons = menuButtons()
    ;(buttons[1] as HTMLButtonElement).click()
    await wrapper.vm.$nextTick()

    expect(items[0]![1]!.onSelect).toHaveBeenCalledTimes(1)
    expect(items[0]![0]!.onSelect).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toBeTruthy()
  })

  it('keeps the menu open when a checkbox item is toggled', async () => {
    const onSelect = vi.fn()
    const items: ContextMenuItem[][] = [
      [{ label: 'Add widget', icon: 'i-lucide-plus', type: 'checkbox', checked: true, onSelect }]
    ]
    const wrapper = await mountMenu({ open: true, x: 0, y: 0, items })
    const button = menuButtons()[0] as HTMLButtonElement
    button.click()
    await wrapper.vm.$nextTick()

    expect(onSelect).toHaveBeenCalledTimes(1)
    // Checkbox toggles are sticky — only an outside click dismisses the menu.
    expect(wrapper.emitted('close')).toBeFalsy()
  })

  // A row can carry one small trailing control (the "remove this widget panel"
  // cross in the header's panels menu). It is a button of its own beside the row.
  describe('rowAction', () => {
    function rowItems() {
      const toggle = vi.fn()
      const remove = vi.fn()
      const items = [[
        { label: 'Settings', type: 'checkbox', checked: true, onSelect: vi.fn() },
        { label: 'Race finder', type: 'checkbox', checked: true, onSelect: toggle, rowAction: { icon: 'i-lucide-x', label: 'Remove panel: Race finder', onSelect: remove } }
      ]] as unknown as ContextMenuItem[][]
      return { items, toggle, remove }
    }
    const actions = () => [...document.body.querySelectorAll<HTMLButtonElement>('[data-row-action]')]

    it('renders only on the rows that declare one, named for assistive tech', async () => {
      const { items } = rowItems()
      await mountMenu({ open: true, x: 0, y: 0, items })
      expect(actions()).toHaveLength(1)
      expect(actions()[0]!.getAttribute('aria-label')).toBe('Remove panel: Race finder')
      // Reachable with the menu's own arrow keys.
      expect(actions()[0]!.getAttribute('role')).toBe('menuitem')
    })

    it('runs its own handler, not the row\'s, and keeps the menu open', async () => {
      const { items, toggle, remove } = rowItems()
      const wrapper = await mountMenu({ open: true, x: 0, y: 0, items })
      actions()[0]!.click()
      await wrapper.vm.$nextTick()

      expect(remove).toHaveBeenCalledTimes(1)
      expect(toggle).not.toHaveBeenCalled()
      expect(wrapper.emitted('close')).toBeFalsy()
    })

    it('leaves the row itself working', async () => {
      const { items, toggle, remove } = rowItems()
      await mountMenu({ open: true, x: 0, y: 0, items })
      const row = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')].find(b => b.textContent?.includes('Race finder'))!
      row.click()
      expect(toggle).toHaveBeenCalledTimes(1)
      expect(remove).not.toHaveBeenCalled()
    })
  })

  it('emits close on a backdrop pointerdown', async () => {
    const items = makeItems()
    const wrapper = await mountMenu({ open: true, x: 0, y: 0, items })
    const backdrop = document.body.querySelector('div.fixed.inset-0') as HTMLElement
    backdrop.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('close')).toBeTruthy()
  })

  it('renders nothing when open is false', async () => {
    await mountMenu({ open: false, x: 0, y: 0, items: makeItems() })
    expect(document.body.querySelector('div.fixed.inset-0')).toBeNull()
  })

  // Rows with `children` are section flyouts (one level deep): they open on
  // hover/click instead of running an action, and render as a sibling of the
  // panel so the panel's overflow clipping can't cut them off.
  describe('section flyouts', () => {
    function flyout(): HTMLElement | null {
      const backdrop = document.body.querySelector('div.fixed.inset-0.z-\\[100\\]')
      return (backdrop?.querySelector('div.absolute.z-10') as HTMLElement | null) ?? null
    }

    function sectionItems() {
      const zoomIn = vi.fn()
      const maximize = vi.fn()
      const items: ContextMenuItem[][] = [
        [
          { label: 'Edit', icon: 'i-lucide-pencil', onSelect: vi.fn() },
          {
            label: 'View',
            icon: 'i-lucide-app-window',
            children: [
              [{ label: 'Maximize', icon: 'i-lucide-maximize-2', kbds: ['meta', 'M'], onSelect: maximize }],
              [{ label: 'Zoom in', icon: 'i-lucide-zoom-in', keepOpen: true, onSelect: zoomIn } as ContextMenuItem]
            ]
          }
        ]
      ]
      return { items, zoomIn, maximize }
    }

    function flyoutButton(label: string): HTMLButtonElement {
      const button = [...(flyout()?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes(label))
      if (!button) throw new Error(`flyout row "${label}" missing`)
      return button as HTMLButtonElement
    }

    it('keeps a section\'s children out of the panel until the row is clicked', async () => {
      const { items } = sectionItems()
      const wrapper = await mountMenu({ open: true, x: 0, y: 0, items })
      expect(menuRoot().textContent).toContain('View')
      expect(document.body.textContent).not.toContain('Maximize')
      expect(flyout()).toBeNull()

      ;(menuButtons()[1] as HTMLButtonElement).click()
      await wrapper.vm.$nextTick()
      // Opening a section is not an action: the menu stays up.
      expect(wrapper.emitted('close')).toBeFalsy()
      expect(flyout()?.textContent).toContain('Maximize')
      expect(flyout()?.textContent).toContain('Zoom in')

      // Clicking the row again folds it back.
      ;(menuButtons()[1] as HTMLButtonElement).click()
      await wrapper.vm.$nextTick()
      expect(flyout()).toBeNull()
    })

    it('runs a flyout row and closes — unless the row is keepOpen', async () => {
      const { items, zoomIn, maximize } = sectionItems()
      const wrapper = await mountMenu({ open: true, x: 0, y: 0, items })
      ;(menuButtons()[1] as HTMLButtonElement).click()
      await wrapper.vm.$nextTick()

      // Steppers (zoom +/-) stay up so they can be clicked repeatedly…
      flyoutButton('Zoom in').click()
      await wrapper.vm.$nextTick()
      expect(zoomIn).toHaveBeenCalledTimes(1)
      expect(wrapper.emitted('close')).toBeFalsy()
      expect(flyout()).toBeTruthy()

      // …while an ordinary action dismisses the whole menu.
      flyoutButton('Maximize').click()
      await wrapper.vm.$nextTick()
      expect(maximize).toHaveBeenCalledTimes(1)
      expect(wrapper.emitted('close')).toBeTruthy()
    })

    // The pointer's path from a section row to a lower flyout item runs
    // diagonally over the rows beneath it; an instant close on entering one of
    // those made the flyout vanish mid-way.
    it('gives the pointer a grace period to cross a plain row into the flyout', async () => {
      const { items } = sectionItems()
      const wrapper = await mountMenu({ open: true, x: 0, y: 0, items })
      vi.useFakeTimers()
      try {
        const [edit, view] = [...menuButtons()] as HTMLButtonElement[]
        view!.dispatchEvent(new Event('pointerenter'))
        await wrapper.vm.$nextTick()
        expect(flyout()).toBeTruthy()

        // Crossing a plain row: still open…
        edit!.dispatchEvent(new Event('pointerenter'))
        await wrapper.vm.$nextTick()
        expect(flyout()).toBeTruthy()

        // …and landing in the flyout in time cancels the pending close for good.
        flyout()!.dispatchEvent(new Event('pointerenter'))
        vi.advanceTimersByTime(1000)
        await wrapper.vm.$nextTick()
        expect(flyout()).toBeTruthy()

        // Wandering off onto the plain row and staying there closes it.
        edit!.dispatchEvent(new Event('pointerenter'))
        vi.advanceTimersByTime(1000)
        await wrapper.vm.$nextTick()
        expect(flyout()).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })

    // A finger fires pointerenter and click for the same tap. Hover-opening
    // and then toggling on click shut the submenu before it could be used.
    it('does not open a submenu from hover when the pointer is coarse', async () => {
      const realMatch = window.matchMedia.bind(window)
      window.matchMedia = ((query: string) => ({
        matches: query.includes('coarse'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {}
      })) as unknown as typeof window.matchMedia
      try {
        const { items } = sectionItems()
        const wrapper = await mountMenu({ open: true, x: 0, y: 0, items })
        const view = menuButtons()[1] as HTMLButtonElement
        view.dispatchEvent(new Event('pointerenter'))
        await wrapper.vm.$nextTick()
        expect(flyout()).toBeNull()

        // pointerenter + click, and a duplicate click, are one tap on a phone.
        view.click()
        view.click()
        await wrapper.vm.$nextTick()
        expect(flyout()?.textContent).toContain('Maximize')
      } finally {
        window.matchMedia = realMatch
      }
    })

    // Portrait phones have no second column. The submenu replaces the parent
    // as a sheet that stays inside the screen, with a way back.
    it('opens a section as an on-screen sheet on a phone-width viewport', async () => {
      const prevW = window.innerWidth
      const prevH = window.innerHeight
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
      try {
        const { items, maximize } = sectionItems()
        const wrapper = await mountMenu({ open: true, x: 200, y: 300, items })
        ;(menuButtons()[1] as HTMLButtonElement).click()
        await wrapper.vm.$nextTick()

        // No side column — the submenu is the menu, so it can't hang off-screen.
        expect(flyout()).toBeNull()
        const root = menuRoot()
        expect(root.dataset.mode).toBe('sheet')
        expect(root.textContent).toContain('Maximize')
        expect(root.textContent).toContain('View')
        const left = parseFloat(root.style.left)
        const top = parseFloat(root.style.top)
        expect(left).toBeGreaterThanOrEqual(0)
        expect(left).toBeLessThan(390)
        expect(top).toBeGreaterThanOrEqual(0)
        expect(top).toBeLessThan(844)

        const back = root.querySelector('[data-testid="context-menu-back"]') as HTMLButtonElement
        expect(back).toBeTruthy()
        back.click()
        await wrapper.vm.$nextTick()
        expect(root.dataset.mode).toBe('root')
        expect(root.textContent).not.toContain('Maximize')
        expect(wrapper.emitted('close')).toBeFalsy()

        ;(menuButtons()[1] as HTMLButtonElement).click()
        await wrapper.vm.$nextTick()
        const maximizeButton = [...menuRoot().querySelectorAll('button')].find((b) => b.textContent?.includes('Maximize'))
        expect(maximizeButton).toBeTruthy()
        ;(maximizeButton as HTMLButtonElement).click()
        await wrapper.vm.$nextTick()
        expect(maximize).toHaveBeenCalledTimes(1)
        expect(wrapper.emitted('close')).toBeTruthy()
      } finally {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: prevW })
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: prevH })
      }
    })
  })

  it('renders a report-a-bug footer that opens the shared modal', async () => {
    const { useReportBugModal } = await import('~/composables/ui-chrome/useReportBugModal')
    const { open } = useReportBugModal()
    open.value = false

    const wrapper = await mountMenu({ open: true, x: 0, y: 0, items: makeItems() })
    const reportButton = menuRoot().querySelector('[data-testid="context-menu-report-bug"]')
    expect(reportButton).toBeTruthy()

    ;(reportButton as HTMLButtonElement).click()
    await wrapper.vm.$nextTick()

    expect(open.value).toBe(true)
    expect(wrapper.emitted('close')).toBeTruthy()
  })
})
