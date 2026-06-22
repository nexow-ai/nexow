import { describe, it, expect, vi, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetContextMenu from '~/components/ui/WidgetContextMenu.vue'
import type { MenuItem } from '~/components/ui/WidgetContextMenu.vue'

// The menu teleports its overlay to <body>, so DOM queries go through
// document.body rather than the wrapper. mountSuspended does not auto-unmount,
// and teleported nodes live outside the wrapper's root, so without an explicit
// unmount each mount leaves its overlay behind in <body> and later tests would
// see stale buttons/backdrops. We track every mount and unmount it (plus scrub
// any leftover overlays from <body>) after each case so queries only ever see
// the latest mount.

function makeItems(overrides: Partial<MenuItem>[] = []): MenuItem[] {
  const base: MenuItem[] = [
    { key: 'open', label: 'Open', icon: 'i-lucide-folder', run: vi.fn() },
    { key: 'rename', label: 'Rename', icon: 'i-lucide-pencil', run: vi.fn() },
    { key: 'delete', label: 'Delete', icon: 'i-lucide-trash', danger: true, separated: true, run: vi.fn() }
  ]
  overrides.forEach((o, i) => Object.assign(base[i]!, o))
  return base
}

let mounted: { unmount: () => void }[] = []

async function mountMenu(props: { open: boolean; x: number; y: number; items: MenuItem[] }) {
  const wrapper = await mountSuspended(WidgetContextMenu, { props })
  mounted.push(wrapper)
  return wrapper
}

afterEach(() => {
  // Unmount in reverse order, then strip any teleported overlay that survived,
  // so the next test starts with a clean <body>.
  for (const w of mounted.splice(0).reverse()) w.unmount()
  document.body.querySelectorAll('div.fixed.inset-0.z-\\[100\\]').forEach((n) => n.remove())
})

describe('WidgetContextMenu', () => {
  it('renders one button per item with its label when open', async () => {
    const items = makeItems()
    await mountMenu({ open: true, x: 10, y: 20, items })
    const buttons = document.body.querySelectorAll('button')
    expect(buttons).toHaveLength(items.length)
    const text = document.body.textContent ?? ''
    expect(text).toContain('Open')
    expect(text).toContain('Rename')
    expect(text).toContain('Delete')
  })

  it('clicking an item calls its run() and emits close', async () => {
    const items = makeItems()
    const wrapper = await mountMenu({ open: true, x: 0, y: 0, items })
    const buttons = document.body.querySelectorAll('button')
    // Click the second item ("Rename").
    ;(buttons[1] as HTMLButtonElement).click()
    await wrapper.vm.$nextTick()

    expect(items[1]!.run).toHaveBeenCalledTimes(1)
    expect(items[0]!.run).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toBeTruthy()
  })

  it('emits close on a backdrop pointerdown', async () => {
    const items = makeItems()
    const wrapper = await mountMenu({ open: true, x: 0, y: 0, items })
    // The backdrop is the fixed inset-0 overlay; it's the first child of body's teleport.
    const backdrop = document.body.querySelector('div.fixed.inset-0') as HTMLElement
    expect(backdrop).toBeTruthy()
    backdrop.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('close')).toBeTruthy()
  })

  it('renders nothing when open is false', async () => {
    const items = makeItems()
    await mountMenu({ open: false, x: 0, y: 0, items })
    // No menu overlay should exist in the teleport target.
    expect(document.body.querySelector('div.fixed.inset-0')).toBeNull()
  })
})
