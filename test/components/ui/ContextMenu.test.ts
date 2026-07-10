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

let mounted: { unmount: () => void }[] = []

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
