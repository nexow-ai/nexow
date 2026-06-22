import { describe, it, expect, vi, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { ContextMenuItem } from '@nuxt/ui'
import WidgetContextMenu from '~/components/ui/WidgetContextMenu.vue'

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
  const wrapper = await mountSuspended(WidgetContextMenu, { props })
  mounted.push(wrapper)
  return wrapper
}

afterEach(() => {
  for (const w of mounted.splice(0).reverse()) w.unmount()
  document.body.querySelectorAll('div.fixed.inset-0.z-\\[100\\]').forEach((n) => n.remove())
})

describe('WidgetContextMenu', () => {
  it('renders one button per item with its label when open', async () => {
    const items = makeItems()
    await mountMenu({ open: true, x: 10, y: 20, items })
    const buttons = document.body.querySelectorAll('button')
    expect(buttons).toHaveLength(3)
    expect(document.body.textContent).toContain('Delete')
  })

  it('clicking an item calls onSelect and emits close', async () => {
    const items = makeItems()
    const wrapper = await mountMenu({ open: true, x: 0, y: 0, items })
    const buttons = document.body.querySelectorAll('button')
    ;(buttons[1] as HTMLButtonElement).click()
    await wrapper.vm.$nextTick()

    expect(items[0]![1]!.onSelect).toHaveBeenCalledTimes(1)
    expect(items[0]![0]!.onSelect).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toBeTruthy()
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
})
