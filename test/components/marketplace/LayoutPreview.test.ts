// A screen's layout as a miniature wireframe. This is what a screen/workspace card
// shows INSTEAD of a live preview: a screen can carry dozens of widgets and
// hundreds of KB of code, and the catalogue deliberately never downloads it.
//
// The clamping is the load-bearing part. Scrolling screens legitimately allow
// geometry past 1, and a payload authored on another canvas can carry boxes that
// overflow — unclamped, those paint outside the card and over the surrounding
// grid.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LayoutPreview from '~/components/marketplace/LayoutPreview.vue'
import type { AssetBox } from '~/marketplace/assetTypes'

const box = (over: Partial<AssetBox> = {}): AssetBox =>
  ({ fx: 0, fy: 0, fw: 0.5, fh: 0.5, ...over }) as AssetBox

const mount = (props: { boxes: AssetBox[], dense?: boolean }) =>
  mountSuspended(LayoutPreview, { props })

const boxes = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('.absolute')
const styleOf = (w: Awaited<ReturnType<typeof mount>>, i = 0) => boxes(w)[i]!.attributes('style') ?? ''

describe('LayoutPreview', () => {
  it('draws one box per widget at its fractional geometry', async () => {
    const wrapper = await mount({ boxes: [box({ fx: 0.25, fy: 0.5, fw: 0.5, fh: 0.25 }), box()] })

    expect(boxes(wrapper)).toHaveLength(2)
    expect(styleOf(wrapper)).toContain('left: 25%')
    expect(styleOf(wrapper)).toContain('top: 50%')
    expect(styleOf(wrapper)).toContain('width: 50%')
    expect(styleOf(wrapper)).toContain('height: 25%')
  })

  // The frame is the card's aspect; the wireframe has to keep it whatever the
  // payload says.
  it('keeps a fixed 16:10 frame', async () => {
    const wrapper = await mount({ boxes: [] })

    expect(wrapper.classes()).toContain('aspect-[16/10]')
    expect(wrapper.classes()).toContain('overflow-hidden')
  })

  describe('clamping', () => {
    // Scrolling screens allow geometry past 1; unclamped it paints over the grid.
    it('pulls a box back inside the frame', async () => {
      const wrapper = await mount({ boxes: [box({ fx: 1.5, fy: 2, fw: 0.5, fh: 0.5 })] })

      expect(styleOf(wrapper)).toContain('left: 100%')
      expect(styleOf(wrapper)).toContain('top: 100%')
    })

    it('clamps a negative origin to the frame edge', async () => {
      const wrapper = await mount({ boxes: [box({ fx: -0.5, fy: -1 })] })

      expect(styleOf(wrapper)).toContain('left: 0%')
      expect(styleOf(wrapper)).toContain('top: 0%')
    })

    // A box that starts three-quarters across can only be a quarter wide before
    // it leaves the card.
    it('trims a box to what is left of the frame', async () => {
      const wrapper = await mount({ boxes: [box({ fx: 0.75, fy: 0.8, fw: 1, fh: 1 })] })

      expect(styleOf(wrapper)).toContain('width: 25%')
      expect(styleOf(wrapper)).toMatch(/height: 19\.9|height: 20%/)
    })

    // A zero-sized box would vanish; a hairline still says "something is here".
    it('gives a zero-sized box a visible minimum', async () => {
      const wrapper = await mount({ boxes: [box({ fw: 0, fh: 0 })] })

      expect(styleOf(wrapper)).toContain('width: 2%')
      expect(styleOf(wrapper)).toContain('height: 2%')
    })
  })

  describe('groups', () => {
    // A container reads as a container: dashed, so a mosaic doesn't look like one
    // oversized widget sitting behind the others.
    it('outlines a group box differently from a widget', async () => {
      const wrapper = await mount({ boxes: [box({ group: true }), box()] })

      expect(boxes(wrapper)[0]!.classes()).toContain('border-dashed')
      expect(boxes(wrapper)[1]!.classes()).not.toContain('border-dashed')
    })
  })

  describe('titles', () => {
    it('labels each box when there is room', async () => {
      const wrapper = await mount({ boxes: [box({ title: 'BTC chart' })] })

      expect(wrapper.text()).toContain('BTC chart')
    })

    // Several wireframes side by side (a workspace card) leave no room for text.
    it('drops the labels in dense mode', async () => {
      const wrapper = await mount({ boxes: [box({ title: 'BTC chart' })], dense: true })

      expect(wrapper.text()).not.toContain('BTC chart')
    })

    it('draws an untitled box without an empty label', async () => {
      const wrapper = await mount({ boxes: [box()] })

      expect(wrapper.find('span').exists()).toBe(false)
    })
  })

  // An empty screen still gets a card; a blank frame would read as a failed load.
  it('marks an empty layout rather than rendering a blank frame', async () => {
    const wrapper = await mount({ boxes: [] })

    expect(wrapper.find('[name="i-lucide-layout-dashboard"]').exists()).toBe(true)
  })
})
