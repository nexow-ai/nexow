// Keyboard + ARIA contract of the hand-rolled context menu (WAI-ARIA menu
// pattern): roles, focus on open, arrow / Home / End navigation that skips
// disabled rows, ArrowRight / ArrowLeft into and out of a submenu, Escape
// stepping back, and focus returning to where it was when the menu closes.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { config } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { ContextMenuItem } from '@nuxt/ui'
import ContextMenu from '~/components/ui/ContextMenu.vue'

const mounted: { unmount: () => void }[] = []

async function mountMenu(items: ContextMenuItem[][], open = true) {
  const wrapper = await mountSuspended(ContextMenu, {
    props: { open, x: 10, y: 10, items },
    global: { stubs: config.global.stubs }
  })
  mounted.push(wrapper)
  return wrapper
}

const tick = () => new Promise((r) => setTimeout(r, 0))

function panel(): HTMLElement {
  const el = document.body.querySelector<HTMLElement>('[role="menu"]')
  if (!el) throw new Error('menu missing')
  return el
}

function press(key: string) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
}

function focusedLabel(): string {
  return (document.activeElement?.textContent ?? '').trim()
}

afterEach(() => {
  for (const w of mounted.splice(0).reverse()) w.unmount()
  document.body.querySelectorAll('div.fixed.inset-0.z-\\[100\\]').forEach((n) => n.remove())
})

describe('ContextMenu keyboard + ARIA', () => {
  it('exposes menu roles, checkbox state and submenu affordances', async () => {
    await mountMenu([
      [
        { label: 'Open', onSelect: vi.fn() },
        { label: 'Snap', type: 'checkbox', checked: true, onSelect: vi.fn() },
        { label: 'More', children: [{ label: 'Inner', onSelect: vi.fn() }] }
      ]
    ])
    const root = panel()
    expect(root.getAttribute('tabindex')).toBe('-1')
    const rows = [...root.querySelectorAll('[role^="menuitem"]')]
    expect(rows.map((r) => r.getAttribute('role'))).toEqual(['menuitem', 'menuitemcheckbox', 'menuitem', 'menuitem'])
    expect(rows[1]!.getAttribute('aria-checked')).toBe('true')
    expect(rows[2]!.getAttribute('aria-haspopup')).toBe('menu')
    expect(rows[2]!.getAttribute('aria-expanded')).toBe('false')
  })

  it('focuses the panel on open and walks enabled rows with arrows, Home and End', async () => {
    await mountMenu([
      [
        { label: 'First', onSelect: vi.fn() },
        { label: 'Skipped', disabled: true, onSelect: vi.fn() },
        { label: 'Second', onSelect: vi.fn() }
      ]
    ])
    await tick()
    expect(document.activeElement).toBe(panel())

    press('ArrowDown')
    expect(focusedLabel()).toBe('First')
    press('ArrowDown')
    expect(focusedLabel()).toBe('Second')
    press('End')
    expect(focusedLabel()).toContain('Report a bug')
    press('ArrowDown') // wraps
    expect(focusedLabel()).toBe('First')
    press('ArrowUp') // wraps back
    expect(focusedLabel()).toContain('Report a bug')
    press('Home')
    expect(focusedLabel()).toBe('First')
  })

  it('ArrowRight opens a submenu and focuses its first row; ArrowLeft returns to the parent row', async () => {
    await mountMenu([
      [
        { label: 'Open', onSelect: vi.fn() },
        { label: 'More', children: [{ label: 'Inner one', onSelect: vi.fn() }, { label: 'Inner two', onSelect: vi.fn() }] }
      ]
    ])
    await tick()
    press('ArrowDown')
    press('ArrowDown')
    expect(focusedLabel()).toBe('More')

    press('ArrowRight')
    await tick()
    await tick()
    expect(focusedLabel()).toBe('Inner one')
    press('ArrowDown')
    expect(focusedLabel()).toBe('Inner two')

    press('ArrowLeft')
    await tick()
    await tick()
    expect(focusedLabel()).toBe('More')
    expect(document.activeElement?.getAttribute('aria-expanded')).toBe('false')
  })

  it('Escape closes an open submenu first, then the menu', async () => {
    const wrapper = await mountMenu([
      [{ label: 'More', children: [{ label: 'Inner', onSelect: vi.fn() }] }]
    ])
    await tick()
    press('ArrowDown')
    press('ArrowRight')
    await tick()
    await tick()
    press('Escape')
    await tick()
    expect(wrapper.emitted('close')).toBeFalsy()
    press('Escape')
    expect(wrapper.emitted('close')).toBeTruthy()
  })

  it('returns focus to the element that had it when the menu closes', async () => {
    const opener = document.createElement('button')
    opener.textContent = 'opener'
    document.body.appendChild(opener)
    opener.focus()

    const wrapper = await mountMenu([[{ label: 'Open', onSelect: vi.fn() }]], false)
    await wrapper.setProps({ open: true })
    await tick()
    expect(document.activeElement).toBe(panel())

    await wrapper.setProps({ open: false })
    await tick()
    await tick()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('leaves focus alone when an item already moved it (e.g. into a dialog)', async () => {
    const opener = document.createElement('button')
    const dialogField = document.createElement('input')
    document.body.append(opener, dialogField)
    opener.focus()

    const wrapper = await mountMenu([[{ label: 'Open', onSelect: vi.fn() }]], false)
    await wrapper.setProps({ open: true })
    await tick()
    dialogField.focus()
    await wrapper.setProps({ open: false })
    await tick()
    await tick()
    expect(document.activeElement).toBe(dialogField)
    opener.remove()
    dialogField.remove()
  })
})
