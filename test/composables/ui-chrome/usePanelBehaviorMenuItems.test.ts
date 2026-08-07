import { describe, expect, it, beforeEach } from 'vitest'
import { defineComponent, type Ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { usePanelBehaviorMenuItems } from '~/composables/ui-chrome/usePanelBehaviorMenuItems'
import { usePanelBehavior } from '~/composables/ui-chrome/usePanelBehavior'

// The panel-layout checkboxes, shared verbatim by the panel bar's context menu
// and each panel surface's own. Two of them can be FORCED by the viewport (a
// phone can't fit two panels side by side, and push mode can't leave the header
// under 560px) — a forced item shows the forced value and refuses the click, so
// the menu never lies about what the layout is actually doing.

/** The subset of ContextMenuItem this composable populates. */
interface CheckboxItem {
  label?: string
  checked?: boolean
  disabled?: boolean
  onSelect?: (e: Event) => void
}

/** Mount a throwaway host: `useI18n` needs a component instance. */
async function items(): Promise<Ref<CheckboxItem[]>> {
  let out: Ref<CheckboxItem[]> | null = null
  const Host = defineComponent({
    setup() {
      out = usePanelBehaviorMenuItems().behaviorItems as unknown as Ref<CheckboxItem[]>
      return () => null
    }
  })
  await mountSuspended(Host)
  return out!
}

function pick(list: CheckboxItem[], i: number): CheckboxItem {
  const item = list[i]
  if (!item) throw new Error(`no menu item at ${i}`)
  return item
}

describe('usePanelBehaviorMenuItems', () => {
  beforeEach(() => {
    const { panelSwitcher, panelOverlay, panelResizable, panelSameSize } = usePanelBehavior()
    panelSwitcher.value = true
    panelOverlay.value = false
    panelResizable.value = true
    panelSameSize.value = false
    // Desktop, wide enough that push mode never force-enables overlay.
    useState<boolean>('nexow-panels-small-screen').value = false
    useState<number>('nexow-panels-viewport-w').value = 1600
  })

  it('offers switcher, overlay, resizable and same-size as checkboxes in that order', async () => {
    const list = (await items()).value
    expect(list).toHaveLength(4)
    for (const item of list) {
      expect(item).toMatchObject({ type: 'checkbox' })
      // Real translations, not raw keys leaking into the menu.
      expect(item.label).toBeTruthy()
      expect(item.label).not.toContain('settings.appearance')
    }
  })

  it('mirrors the live behaviour flags', async () => {
    const list = await items()
    const { panelOverlay, panelSameSize } = usePanelBehavior()

    expect(pick(list.value, 0).checked).toBe(true) // switcher
    expect(pick(list.value, 1).checked).toBe(false) // overlay
    expect(pick(list.value, 2).checked).toBe(true) // resizable
    expect(pick(list.value, 3).checked).toBe(false) // same-size

    panelOverlay.value = true
    expect(pick(list.value, 1).checked).toBe(true)

    panelSameSize.value = true
    expect(pick(list.value, 3).checked).toBe(true)
  })

  it('toggles each flag on select', async () => {
    const list = await items()
    const { panelSwitcher, panelOverlay, panelResizable, panelSameSize } = usePanelBehavior()

    pick(list.value, 0).onSelect?.(new Event('select'))
    expect(panelSwitcher.value).toBe(false)

    pick(list.value, 1).onSelect?.(new Event('select'))
    expect(panelOverlay.value).toBe(true)

    pick(list.value, 2).onSelect?.(new Event('select'))
    expect(panelResizable.value).toBe(false)

    pick(list.value, 3).onSelect?.(new Event('select'))
    expect(panelSameSize.value).toBe(true)
  })

  // On a phone the switcher AND overlay are forced on. The menu must show them
  // checked, disabled, and — the part a `disabled` prop alone doesn't guarantee —
  // inert if something dispatches the select anyway.
  it('locks the forced items on a small screen', async () => {
    useState<boolean>('nexow-panels-small-screen').value = true
    const list = await items()
    const { panelSwitcher, panelOverlay } = usePanelBehavior()
    panelSwitcher.value = false
    panelOverlay.value = false

    const switcher = pick(list.value, 0)
    const overlay = pick(list.value, 1)
    expect(switcher).toMatchObject({ checked: true, disabled: true })
    expect(overlay).toMatchObject({ checked: true, disabled: true })

    switcher.onSelect?.(new Event('select'))
    overlay.onSelect?.(new Event('select'))
    expect(panelSwitcher.value).toBe(false)
    expect(panelOverlay.value).toBe(false)

    // Resizable and same-size are never forced — they stay live on a phone.
    expect(pick(list.value, 2).disabled).toBeFalsy()
    expect(pick(list.value, 3).disabled).toBeFalsy()
  })
})
