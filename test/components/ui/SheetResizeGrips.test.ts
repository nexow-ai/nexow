// The grips that shrink a maximized surface (panel sheet / full-screen widget).
//
// The sheet stays CENTRED, so an edge moves with its mirror: the size changes by
// twice the pointer's travel, or the edge would lag behind the cursor.
//
// And like UiPanelResizeHandle, the reason for the teleported layer: the sheet hosts
// a widget iframe, the gesture drags an edge INTO it, and without the shield the
// iframe swallows the pointer on the first frame.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SheetResizeGrips from '~/components/ui/SheetResizeGrips.vue'
import { __resetSheetSizeForTests, useSheetSize, type SheetSize } from '~/composables/ui-chrome/useSheetSize'

const KEY = 'panel:library'
const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  sessionStorage.clear()
  __resetSheetSizeForTests()
  useState<Record<string, SheetSize>>('nexow-sheet-sizes').value = {}
  useState<number>('nexow-ui-zoom').value = 1
  // happy-dom's default window: pin it so the clamp is deterministic.
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) {
    try { wrapper.unmount() }
    catch { /* already unmounted by the case itself */ }
  }
  document.body.innerHTML = ''
})

async function mount() {
  const wrapper = await mountSuspended(SheetResizeGrips, {
    props: { sizeKey: KEY },
    attachTo: document.body
  })
  mounted.push(wrapper)
  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof mount>>
const grip = (w: Wrapper, edge: string) => w.find(`[data-sheet-grip="${edge}"]`)

function pointer(type: string, clientX: number, clientY: number) {
  const e = new Event(type, { bubbles: true, cancelable: true }) as Event & { clientX: number, clientY: number, button: number }
  e.clientX = clientX
  e.clientY = clientY
  e.button = 0
  return e
}

function flushFrame() {
  return new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
}

async function drag(w: Wrapper, edge: string, from: [number, number], to: [number, number]) {
  grip(w, edge).element.dispatchEvent(pointer('pointerdown', from[0], from[1]))
  window.dispatchEvent(pointer('pointermove', to[0], to[1]))
  await flushFrame()
}

const shield = () => document.querySelector('.sheet-grip-shield')
const size = () => useSheetSize().sizeFor(KEY)

describe('SheetResizeGrips', () => {
  it('offers the four edges and four corners, each named', async () => {
    const wrapper = await mount()
    const grips = wrapper.findAll('[role="separator"]')
    expect(grips).toHaveLength(8)
    for (const g of grips) expect(g.attributes('aria-label')).toBeTruthy()
    expect(grip(wrapper, 'right').attributes('aria-label')).toBe('Resize from the right edge')
  })

  describe('dragging', () => {
    // From the full viewport (1200×800): the right edge pulled 100px in takes
    // 100px off EACH side.
    it('shrinks the width symmetrically from the right edge', async () => {
      const wrapper = await mount()
      await drag(wrapper, 'right', [1200, 400], [1100, 400])
      expect(size()).toEqual({ w: 1000, h: null })
    })

    it('shrinks from the left edge when it moves right', async () => {
      const wrapper = await mount()
      await drag(wrapper, 'left', [0, 400], [150, 400])
      expect(size()).toEqual({ w: 900, h: null })
    })

    it('shrinks the height from the bottom edge and from the top edge', async () => {
      const wrapper = await mount()
      await drag(wrapper, 'bottom', [600, 800], [600, 700])
      expect(size()).toEqual({ w: null, h: 600 })
      window.dispatchEvent(pointer('pointerup', 600, 700))

      await drag(wrapper, 'top', [600, 100], [600, 150])
      expect(size()).toEqual({ w: null, h: 500 })
    })

    it('resizes both axes from a corner', async () => {
      const wrapper = await mount()
      await drag(wrapper, 'bottom-right', [1200, 800], [1050, 700])
      expect(size()).toEqual({ w: 900, h: 600 })
    })

    // Every move is measured from where the drag started, from the size it had then.
    it('grows a shrunk sheet back, from its remembered size', async () => {
      useSheetSize().setSize(KEY, { w: 800, h: 500 }, { w: 1200, h: 800 })
      const wrapper = await mount()
      await drag(wrapper, 'right', [1000, 400], [1050, 400])
      expect(size()).toEqual({ w: 900, h: 500 })
    })

    it('never goes under the minimum sheet', async () => {
      const wrapper = await mount()
      await drag(wrapper, 'bottom-right', [1200, 800], [10, 10])
      expect(size()).toEqual({ w: 360, h: 280 })
    })

    it('is the full viewport again once dragged back to the edges', async () => {
      useSheetSize().setSize(KEY, { w: 800, h: 500 }, { w: 1200, h: 800 })
      const wrapper = await mount()
      await drag(wrapper, 'bottom-right', [1000, 650], [1400, 900])
      expect(size()).toBeNull()
    })

    // The app zoom lives on <html>: pointer coordinates are unzoomed, sizes are not.
    it('converts the pointer travel through the app zoom', async () => {
      useState<number>('nexow-ui-zoom').value = 2
      const wrapper = await mount()
      // Layout viewport is 600×400; 100 screen px = 50 layout px, both sides.
      await drag(wrapper, 'right', [1200, 400], [1100, 400])
      expect(size()).toEqual({ w: 500, h: null })
    })

    it('coalesces the moves of one frame into one write', async () => {
      const wrapper = await mount()
      grip(wrapper, 'right').element.dispatchEvent(pointer('pointerdown', 1200, 400))
      window.dispatchEvent(pointer('pointermove', 1150, 400))
      window.dispatchEvent(pointer('pointermove', 1100, 400))
      expect(size()).toBeNull()
      await flushFrame()
      expect(size()).toEqual({ w: 1000, h: null })
    })

    it('ends on the release position and stops following the pointer', async () => {
      const wrapper = await mount()
      grip(wrapper, 'right').element.dispatchEvent(pointer('pointerdown', 1200, 400))
      window.dispatchEvent(pointer('pointermove', 1100, 400))
      window.dispatchEvent(pointer('pointerup', 1100, 400))
      expect(size()).toEqual({ w: 1000, h: null })

      window.dispatchEvent(pointer('pointermove', 900, 400))
      await flushFrame()
      expect(size()).toEqual({ w: 1000, h: null })
    })

    it('stops on a cancelled gesture and when the grips go away mid-drag', async () => {
      const wrapper = await mount()
      await drag(wrapper, 'right', [1200, 400], [1100, 400])
      window.dispatchEvent(pointer('pointercancel', 1100, 400))
      window.dispatchEvent(pointer('pointermove', 900, 400))
      await flushFrame()
      expect(size()).toEqual({ w: 1000, h: null })

      await drag(wrapper, 'right', [1100, 400], [1090, 400])
      wrapper.unmount()
      window.dispatchEvent(pointer('pointermove', 700, 400))
      await flushFrame()
      expect(size()).toEqual({ w: 980, h: null })
    })

    it('suppresses the browser\'s own drag behaviour and keeps the press to itself', async () => {
      const wrapper = await mount()
      const e = pointer('pointerdown', 1200, 400)
      let bubbled = false
      wrapper.element.parentElement?.addEventListener('pointerdown', () => { bubbled = true })
      grip(wrapper, 'right').element.dispatchEvent(e)
      expect(e.defaultPrevented).toBe(true)
      expect(bubbled).toBe(false)
    })

    it('tells its host while a drag is on', async () => {
      const wrapper = await mount()
      grip(wrapper, 'right').element.dispatchEvent(pointer('pointerdown', 1200, 400))
      window.dispatchEvent(pointer('pointerup', 1200, 400))
      expect(wrapper.emitted('resizing')).toEqual([[true], [false]])
    })
  })

  describe('the drag shield', () => {
    // Without it the widget iframe inside the sheet eats the pointer.
    it('covers the iframes only while dragging', async () => {
      const wrapper = await mount()
      expect(shield()).toBeNull()

      grip(wrapper, 'right').element.dispatchEvent(pointer('pointerdown', 1200, 400))
      await wrapper.vm.$nextTick()
      expect(shield()).toBeTruthy()
      expect(shield()!.classList.contains('z-[100]')).toBe(true)

      window.dispatchEvent(pointer('pointerup', 1200, 400))
      await wrapper.vm.$nextTick()
      expect(shield()).toBeNull()
    })
  })

  describe('keyboard', () => {
    it('puts the right and bottom edges in the tab order', async () => {
      const wrapper = await mount()
      expect(grip(wrapper, 'right').attributes('tabindex')).toBe('0')
      expect(grip(wrapper, 'bottom').attributes('tabindex')).toBe('0')
      expect(grip(wrapper, 'top-left').attributes('tabindex')).toBe('-1')
    })

    it('steps the size with the arrows along the edge\'s own axis', async () => {
      const wrapper = await mount()
      await grip(wrapper, 'right').trigger('keydown', { key: 'ArrowLeft' })
      expect(size()).toEqual({ w: 1168, h: null })
      await grip(wrapper, 'right').trigger('keydown', { key: 'ArrowRight' })
      expect(size()).toBeNull()

      await grip(wrapper, 'bottom').trigger('keydown', { key: 'ArrowUp' })
      expect(size()).toEqual({ w: null, h: 768 })
      // The other axis is not this grip's.
      await grip(wrapper, 'bottom').trigger('keydown', { key: 'ArrowLeft' })
      expect(size()).toEqual({ w: null, h: 768 })
    })

    // Escape restores the surface (PanelStack / the full-screen lease listen on
    // window): a grip holding focus must let it through.
    it('lets Escape through', async () => {
      const wrapper = await mount()
      let seen = false
      const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') seen = true }
      window.addEventListener('keydown', onKey)
      grip(wrapper, 'right').element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      window.removeEventListener('keydown', onKey)
      expect(seen).toBe(true)
    })
  })

  it('goes back to the full viewport on a double click', async () => {
    useSheetSize().setSize(KEY, { w: 800, h: 500 }, { w: 1200, h: 800 })
    const wrapper = await mount()
    await grip(wrapper, 'right').trigger('dblclick')
    expect(size()).toBeNull()
  })
})
