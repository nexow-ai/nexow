// The stroke shell around an active panel sub-tab. It exists because a CSS border
// fillet can't stay smooth at the larger radii: the sub-header's straight 1px rule
// still runs through the scoop, so the join reads as a notch. One SVG path
// replaces that segment, and a cover strip hides the rule underneath.
//
// Everything here is geometry, so that is what the tests pin: the path is one
// continuous open stroke, the radius is clamped so the top corners and the
// scoops can never collide, and nothing is drawn at all until the element has
// actually been measured (an unmeasured shell would emit a degenerate path).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TabSubShell from '~/components/ui/TabSubShell.vue'

/** Fake the layout the component reads through getBoundingClientRect. */
function stubBoxes(shell: { width: number, height: number }, radiusWidth: number) {
  const original = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function () {
    const isProbe = (this as Element).classList.contains('chrome-tab-sub-radius')
    const box = isProbe
      ? { width: radiusWidth, height: 0 }
      : { width: shell.width, height: shell.height }
    return { ...box, x: 0, y: 0, top: 0, left: 0, right: box.width, bottom: box.height, toJSON: () => ({}) } as DOMRect
  }
  return () => {
    Element.prototype.getBoundingClientRect = original
  }
}

let restore: (() => void) | null = null

beforeEach(() => {
  // happy-dom has no ResizeObserver; the component guards for it, and the tests
  // remeasure by toggling `active` instead.
  vi.stubGlobal('ResizeObserver', undefined)
})

afterEach(() => {
  restore?.()
  restore = null
  vi.unstubAllGlobals()
})

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(TabSubShell, { props, slots: { default: 'Overview' } })

const path = (w: Awaited<ReturnType<typeof mount>>) =>
  w.find('.chrome-tab-sub-stroke-path').attributes('d') ?? ''

describe('TabSubShell', () => {
  it('renders whatever the tab put inside it', async () => {
    restore = stubBoxes({ width: 100, height: 30 }, 8)
    const wrapper = await mount({ active: true })

    expect(wrapper.text()).toContain('Overview')
  })

  // The stroke is the ACTIVE tab's outline; drawing it on every tab would box
  // them all in.
  it('draws nothing for an inactive tab', async () => {
    restore = stubBoxes({ width: 100, height: 30 }, 8)
    const wrapper = await mount()

    expect(wrapper.find('svg').exists()).toBe(false)
    expect(wrapper.classes()).not.toContain('chrome-tab-sub-shell--active')
  })

  // Before layout there is no width, height or radius to draw with; emitting a
  // path anyway would put a degenerate stroke on screen for a frame.
  it('draws nothing until it has been measured', async () => {
    restore = stubBoxes({ width: 0, height: 0 }, 0)
    const wrapper = await mount({ active: true })

    expect(wrapper.find('svg').exists()).toBe(false)
  })

  it('draws nothing when the theme radius resolves to zero', async () => {
    restore = stubBoxes({ width: 100, height: 30 }, 0)
    const wrapper = await mount({ active: true })

    expect(wrapper.find('svg').exists()).toBe(false)
  })

  describe('the outline', () => {
    // One continuous open stroke: left fillet → left → top → right → right
    // fillet. Same 1px path the header accent uses around a panel button —
    // no second glow stroke (that bloomed the fillets into a different shape).
    it('runs from the left fillet to the right one in a single path', async () => {
      restore = stubBoxes({ width: 100, height: 30 }, 6)
      const wrapper = await mount({ active: true })

      // Starts outside the tab on the left, ends outside it on the right, both
      // on the sub-header's mid-line.
      expect(path(wrapper)).toMatch(/^M-6,29\.5 /)
      expect(path(wrapper)).toMatch(/A6,6 0 0 1 106,29\.5$/)
      const paths = wrapper.findAll('path')
      expect(paths).toHaveLength(1)
      expect(paths[0]!.classes()).toContain('chrome-tab-sub-stroke-path')
    })

    it('turns four corners — two scoops and two top corners', async () => {
      restore = stubBoxes({ width: 100, height: 30 }, 6)
      const wrapper = await mount({ active: true })

      expect(path(wrapper).match(/A/g)).toHaveLength(4)
    })

    // A radius wider than half the tab would make the top corners and the scoops
    // overlap into a bowtie.
    it('clamps the radius to half the shorter side', async () => {
      restore = stubBoxes({ width: 20, height: 30 }, 40)
      const wrapper = await mount({ active: true })

      // min(40, 15, 10) = 10
      expect(path(wrapper)).toMatch(/^M-10,29\.5 /)
      expect(path(wrapper)).toMatch(/A10,10 0 0 1 30,29\.5$/)
    })

    it('clamps against a short tab as well as a narrow one', async () => {
      restore = stubBoxes({ width: 200, height: 10 }, 40)
      const wrapper = await mount({ active: true })

      // min(40, 5, 100) = 5
      expect(path(wrapper)).toMatch(/^M-5,9\.5 /)
    })
  })

  describe('the cover strip', () => {
    // It hides the sub-header's 1px rule under the tab AND under both fillets —
    // a strip only as wide as the tab leaves the rule visible inside the scoops.
    it('spans the tab plus both fillets', async () => {
      restore = stubBoxes({ width: 100, height: 30 }, 6)
      const wrapper = await mount({ active: true })
      const rect = wrapper.find('.chrome-tab-sub-stroke-cover')

      expect(rect.attributes('x')).toBe('-6')
      expect(rect.attributes('width')).toBe('112')
    })

    // The rule's layout row (29–30) plus a pixel each side. The browser snaps the
    // border to a whole device pixel — up to half a pixel ABOVE its layout box at a
    // fractional zoom / DPR — so a strip starting on the row left a faint line
    // showing inside both fillets.
    it('straddles the rule it hides, reaching a pixel above it', async () => {
      restore = stubBoxes({ width: 100, height: 30 }, 6)
      const wrapper = await mount({ active: true })
      const rect = wrapper.find('.chrome-tab-sub-stroke-cover')

      expect(rect.attributes('y')).toBe('28')
      expect(rect.attributes('height')).toBe('3')
    })
  })

  // The probe resolves the theme's radius custom property to px; it is never
  // painted, and announcing it would put an empty element in the tab order.
  it('keeps the radius probe out of the accessibility tree', async () => {
    restore = stubBoxes({ width: 100, height: 30 }, 6)
    const wrapper = await mount({ active: true })

    expect(wrapper.find('.chrome-tab-sub-radius').attributes('aria-hidden')).toBe('true')
    expect(wrapper.find('svg').attributes('aria-hidden')).toBe('true')
  })

  // Becoming active is a layout change the shell has to re-measure for.
  it('measures again when the tab becomes active', async () => {
    restore = stubBoxes({ width: 0, height: 0 }, 0)
    const wrapper = await mount()

    restore()
    restore = stubBoxes({ width: 80, height: 24 }, 4)
    await wrapper.setProps({ active: true })
    await vi.waitFor(() => expect(wrapper.find('svg').exists()).toBe(true))

    expect(path(wrapper)).toMatch(/^M-4,23\.5 /)
  })

  // CSS zoom (Ctrl+/−) inflates getBoundingClientRect; the SVG still draws in
  // offsetWidth pixels. Without undoing that scale the outline would drift.
  it('draws in layout pixels when CSS zoom inflates getBoundingClientRect', async () => {
    const layout = { width: 100, height: 30 }
    const zoom = 1.5
    const originalGBR = Element.prototype.getBoundingClientRect
    const originalOW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    const originalOH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')

    Element.prototype.getBoundingClientRect = function () {
      const isProbe = (this as Element).classList.contains('chrome-tab-sub-radius')
      const box = isProbe
        ? { width: 6 * zoom, height: 0 }
        : { width: layout.width * zoom, height: layout.height * zoom }
      return { ...box, x: 0, y: 0, top: 0, left: 0, right: box.width, bottom: box.height, toJSON: () => ({}) } as DOMRect
    }
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        if ((this as HTMLElement).classList.contains('chrome-tab-sub-radius')) return 6
        if ((this as HTMLElement).classList.contains('chrome-tab-sub-shell')) return layout.width
        return originalOW?.get?.call(this) ?? 0
      }
    })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        if ((this as HTMLElement).classList.contains('chrome-tab-sub-shell')) return layout.height
        return originalOH?.get?.call(this) ?? 0
      }
    })
    restore = () => {
      Element.prototype.getBoundingClientRect = originalGBR
      if (originalOW) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOW)
      else delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth
      if (originalOH) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOH)
      else delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight
    }

    const wrapper = await mount({ active: true })
    // Same path a 100×30 tab with r=6 would draw at 100% zoom.
    expect(path(wrapper)).toMatch(/^M-6,29\.5 /)
    expect(path(wrapper)).toMatch(/A6,6 0 0 1 106,29\.5$/)
  })
})
