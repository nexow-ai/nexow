// The canvas's decorative back layer. Everything it renders is premium
// appearance and the CALLER passes already-gated values, so the component's own
// job is narrow: render only the layers that were asked for, in an order where
// the vignette darkens what is under it, and never intercept a pointer.
//
// The one piece of behaviour is parking the aurora while the tab is hidden.
// Browsers already skip compositing for background tabs — the point is coming
// BACK: a paused animation resumes where it was instead of snapping to wherever
// the clock ran on while nobody was looking.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import DashboardCanvasBackdrop from '~/components/dashboard/DashboardCanvasBackdrop.vue'

const OFF = { pattern: 'none' as const, aurora: false, vignette: 'off' as const }

/** Drive document.visibilityState, which is read-only in happy-dom. */
function setVisibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

afterEach(() => {
  setVisibility('visible')
})

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(DashboardCanvasBackdrop, { props: { ...OFF, ...props } })

describe('DashboardCanvasBackdrop', () => {
  // A free account gets no premium appearance at all — an empty pointer-events
  // layer over the canvas would be pure cost.
  it('renders nothing when every layer is off', async () => {
    const wrapper = await mount()

    expect(wrapper.find('div').exists()).toBe(false)
  })

  it.each([
    ['the grain', { pattern: 'noise' }],
    ['the aurora', { aurora: true }],
    ['the vignette', { vignette: 'soft' }]
  ])('appears for %s alone', async (_label, props) => {
    const wrapper = await mount(props)

    expect(wrapper.find('div').exists()).toBe(true)
  })

  describe('the layers', () => {
    // Only the `noise` pattern needs a masked element; the rest are painted by
    // .canvas-grid itself.
    it('draws grain only for the noise pattern', async () => {
      const noise = await mount({ pattern: 'noise' })
      expect(noise.find('.canvas-noise').exists()).toBe(true)

      const dots = await mount({ pattern: 'dots', aurora: true })
      expect(dots.find('.canvas-noise').exists()).toBe(false)
    })

    it('draws the aurora as two drifting blobs', async () => {
      const wrapper = await mount({ aurora: true })

      expect(wrapper.find('.canvas-aurora__blob--a').exists()).toBe(true)
      expect(wrapper.find('.canvas-aurora__blob--b').exists()).toBe(true)
    })

    it('draws no vignette when it is switched off', async () => {
      const wrapper = await mount({ aurora: true })

      expect(wrapper.find('.canvas-vignette').exists()).toBe(false)
    })

    it.each(['soft', 'strong'])('draws a %s vignette', async (vignette) => {
      const wrapper = await mount({ vignette })

      expect(wrapper.find('.canvas-vignette').exists()).toBe(true)
    })

    // The vignette is last so its edge falloff darkens the pattern and the aurora
    // alike; painted first it would sit under them and do nothing.
    it('paints the vignette over the other layers', async () => {
      const wrapper = await mount({ pattern: 'noise', aurora: true, vignette: 'soft' })
      const classes = [...wrapper.element.querySelectorAll('div')].map(el => el.className)

      expect(classes.at(-1)).toContain('canvas-vignette')
    })
  })

  // Every screen of every workspace stays mounted, so the canvases nobody is looking at
  // would otherwise each keep drifting two full-size blurred blobs.
  describe('while its canvas is not the one on screen', () => {
    it('parks the drift', async () => {
      const wrapper = await mount({ aurora: true, inactive: true })

      expect(wrapper.find('.canvas-aurora--paused').exists()).toBe(true)
    })

    it('runs when the canvas is the visible one, and resumes after being parked', async () => {
      const wrapper = await mount({ aurora: true, inactive: false })
      expect(wrapper.find('.canvas-aurora--paused').exists()).toBe(false)

      await wrapper.setProps({ inactive: true })
      expect(wrapper.find('.canvas-aurora--paused').exists()).toBe(true)

      await wrapper.setProps({ inactive: false })
      expect(wrapper.find('.canvas-aurora--paused').exists()).toBe(false)
    })
  })

  describe('while the tab is hidden', () => {
    it('parks the drift', async () => {
      const wrapper = await mount({ aurora: true })
      expect(wrapper.find('.canvas-aurora--paused').exists()).toBe(false)

      setVisibility('hidden')
      await wrapper.vm.$nextTick()

      expect(wrapper.find('.canvas-aurora--paused').exists()).toBe(true)
    })

    it('resumes when the tab comes back', async () => {
      const wrapper = await mount({ aurora: true })
      setVisibility('hidden')
      await wrapper.vm.$nextTick()

      setVisibility('visible')
      await wrapper.vm.$nextTick()

      expect(wrapper.find('.canvas-aurora--paused').exists()).toBe(false)
    })

    // Mounting into an already-backgrounded tab must not start the drift running.
    it('starts parked when it mounts into a hidden tab', async () => {
      setVisibility('hidden')
      const wrapper = await mount({ aurora: true })

      expect(wrapper.find('.canvas-aurora--paused').exists()).toBe(true)
    })

    // A canvas torn down (screen switch) must not leave a listener updating a
    // component that is gone.
    it('stops listening once unmounted', async () => {
      const spy = vi.spyOn(document, 'removeEventListener')
      const wrapper = await mount({ aurora: true })

      wrapper.unmount()
      expect(spy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
      spy.mockRestore()
    })
  })

  // It sits under every widget inside the canvas's CONTENT wrapper — an inset-0
  // layer on the scroll container itself would only cover the first screenful.
  it('spans its wrapper without catching a pointer or a screen reader', async () => {
    const wrapper = await mount({ aurora: true })
    const root = wrapper.find('div')

    expect(root.classes()).toContain('pointer-events-none')
    expect(root.classes()).toContain('absolute')
    expect(root.attributes('aria-hidden')).toBe('true')
  })
})
