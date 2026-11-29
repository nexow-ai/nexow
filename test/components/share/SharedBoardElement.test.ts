// Read-only rendering of one whiteboard element on a shared screen. The
// interactive twin (dashboard/BoardElementBox) measures pixels; this one sizes
// everything in PERCENTAGES so it needs no live measurement — the shared canvas
// is %-positioned and a visitor's viewport is not the author's.
//
// The subtle one is the arrow marker id: two arrows on the same board that share
// a <marker> id would make one of them borrow the other's head, so the id has to
// be per element.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SharedBoardElement from '~/components/share/SharedBoardElement.vue'
import type { BoardElement } from '~/utils/dashboard/boardElement'

function element(over: Partial<BoardElement> = {}): BoardElement {
  return { id: 'b1', kind: 'rect', fx: 0, fy: 0, fw: 0.2, fh: 0.2, ...over } as BoardElement
}

const mount = (over: Partial<BoardElement> = {}) =>
  mountSuspended(SharedBoardElement, { props: { element: element(over) } })

describe('SharedBoardElement', () => {
  describe('shapes', () => {
    it('draws a rectangle inset from its box', async () => {
      const wrapper = await mount({ kind: 'rect' })
      const rect = wrapper.find('rect')

      expect(rect.exists()).toBe(true)
      expect(rect.attributes('width')).toBe('96%')
    })

    it('draws an ellipse', async () => {
      const wrapper = await mount({ kind: 'ellipse' })

      expect(wrapper.find('ellipse').exists()).toBe(true)
      expect(wrapper.find('rect').exists()).toBe(false)
    })

    // An outline and a filled shape are different marks; the fill has to follow
    // the flag rather than always being on.
    it('fills only when the element says so', async () => {
      const hollow = await mount({ kind: 'rect' })
      expect(hollow.find('rect').attributes('style')).toContain('fill-opacity: 0')

      const filled = await mount({ kind: 'rect', filled: true })
      expect(filled.find('rect').attributes('style')).toContain('fill-opacity: 0.18')
    })

    it('honours the author\'s colour and stroke weight', async () => {
      const wrapper = await mount({ kind: 'rect', color: '#ff0088', thickness: 5 })
      const style = wrapper.find('rect').attributes('style')

      expect(style).toContain('#ff0088')
      expect(style).toContain('stroke-width: 5')
    })

    it('falls back to a readable default stroke', async () => {
      const wrapper = await mount({ kind: 'rect' })

      expect(wrapper.find('rect').attributes('style')).toContain('stroke-width: 2')
    })
  })

  describe('lines and arrows', () => {
    // Percentage endpoints per orientation: the read-only trade-off is a hair
    // less padding fidelity in exchange for zero measuring.
    it.each([
      ['h', { x1: '4%', y1: '50%', x2: '96%', y2: '50%' }],
      ['v', { x1: '50%', y1: '4%', x2: '50%', y2: '96%' }],
      ['dd', { x1: '4%', y1: '4%', x2: '96%', y2: '96%' }],
      ['du', { x1: '4%', y1: '96%', x2: '96%', y2: '4%' }]
    ] as const)('lays a %s line out corner to corner', async (dir, pts) => {
      const wrapper = await mount({ kind: 'line', dir })
      const line = wrapper.find('line')

      for (const [attr, value] of Object.entries(pts)) {
        expect(line.attributes(attr)).toBe(value)
      }
    })

    it('defaults to horizontal when no direction was stored', async () => {
      const wrapper = await mount({ kind: 'line' })

      expect(wrapper.find('line').attributes('y1')).toBe('50%')
    })

    // The marker is what makes an arrow an arrow rather than a line.
    it('gives an arrow a head, and a plain line none', async () => {
      const arrow = await mount({ kind: 'arrow' })
      expect(arrow.find('marker').exists()).toBe(true)
      expect(arrow.find('line').attributes('marker-end')).toBe('url(#sb-ah-b1)')

      const line = await mount({ kind: 'line' })
      expect(line.find('marker').exists()).toBe(false)
      expect(line.find('line').attributes('marker-end')).toBeUndefined()
    })

    // Two arrows sharing a marker id would make one borrow the other's head.
    it('names the marker after the element, so two arrows never collide', async () => {
      const wrapper = await mount({ kind: 'arrow', id: 'other' })

      expect(wrapper.find('marker').attributes('id')).toBe('sb-ah-other')
    })
  })

  describe('text and notes', () => {
    it('draws no shape for a text element', async () => {
      const wrapper = await mount({ kind: 'text', content: 'Hello' })

      expect(wrapper.find('svg').exists()).toBe(false)
      expect(wrapper.text()).toBe('Hello')
    })

    it('honours the author\'s font size', async () => {
      const wrapper = await mount({ kind: 'text', content: 'Hello', fontSize: 28 })

      expect(wrapper.find('div.absolute').attributes('style')).toContain('font-size: 28px')
    })

    it('falls back to a readable default size', async () => {
      const wrapper = await mount({ kind: 'text', content: 'Hello' })

      expect(wrapper.find('div.absolute').attributes('style')).toContain('font-size: 16px')
    })

    // A note is paper plus ink; its colour is the PAPER, so the text on it has to
    // be dark regardless of how bright the sticky is.
    it('paints a note as coloured paper with dark ink', async () => {
      const wrapper = await mount({ kind: 'note', content: 'Remember', color: '#ff0088' })

      expect(wrapper.find('.rounded-lg').attributes('style')).toContain('#ff0088')
      expect(wrapper.find('div.absolute.inset-0.overflow-hidden').attributes('style')).toContain('#1f2937')
    })

    it('gives a note default paper when none was chosen', async () => {
      const wrapper = await mount({ kind: 'note', content: 'Remember' })

      expect(wrapper.find('.rounded-lg').attributes('style')).toContain('#fef08a')
    })

    // Whitespace-only content is an abandoned edit, not a label.
    it('renders nothing for empty or blank content', async () => {
      const empty = await mount({ kind: 'text', content: '' })
      expect(empty.find('div.absolute').exists()).toBe(false)

      const blank = await mount({ kind: 'text', content: '   ' })
      expect(blank.find('div.absolute').exists()).toBe(false)
    })

    it('keeps the author\'s line breaks', async () => {
      const wrapper = await mount({ kind: 'text', content: 'one\ntwo' })

      expect(wrapper.find('div.absolute').classes()).toContain('whitespace-pre-wrap')
    })
  })

  describe('a label on a shape', () => {
    it('centres text inside a shape rather than filling the box', async () => {
      const wrapper = await mount({ kind: 'rect', content: 'Zone A' })

      expect(wrapper.find('.items-center.justify-center').exists()).toBe(true)
      expect(wrapper.text()).toBe('Zone A')
    })

    // A label on a line sits ON the stroke; without a backing plate the line
    // runs straight through the letters.
    it('backs a label on a line so the stroke does not run through it', async () => {
      const wrapper = await mount({ kind: 'arrow', content: 'flows to' })
      const label = wrapper.find('.text-center')

      // The plate is the rounded padded box; happy-dom drops the var() background
      // from the style string, so the classes are what can be asserted here.
      expect(label.classes()).toContain('rounded-md')
      expect(label.classes()).toContain('max-w-[85%]')
    })

    it('leaves a label inside a shape unbacked', async () => {
      const wrapper = await mount({ kind: 'rect', content: 'Zone A' })

      expect(wrapper.find('.text-center').classes()).not.toContain('rounded-md')
    })
  })

  describe('media', () => {
    it('renders an uploaded image without a shape SVG', async () => {
      const wrapper = await mount({ kind: 'image', src: 'https://cdn.example/pic.png' })

      expect(wrapper.find('img').attributes('src')).toBe('https://cdn.example/pic.png')
      expect(wrapper.find('svg').exists()).toBe(false)
    })

    it('renders an uploaded video with controls', async () => {
      const wrapper = await mount({ kind: 'video', src: 'https://cdn.example/clip.mp4' })

      const video = wrapper.find('video')
      expect(video.attributes('src')).toBe('https://cdn.example/clip.mp4')
      expect(video.attributes('controls')).toBeDefined()
      expect(wrapper.find('svg').exists()).toBe(false)
    })
  })

  // It is a drawing, not content; the SVG would otherwise be announced as an
  // unlabelled graphic on every element of the board.
  it('keeps the drawing out of the accessibility tree', async () => {
    const wrapper = await mount({ kind: 'rect' })

    expect(wrapper.find('svg').attributes('aria-hidden')).toBe('true')
  })
})


describe('SharedBoardElement — attached connectors', () => {
  it('routes between its boxes as a rounded elbow, through a viewBox of its own box', async () => {
    const boxes = new Map([
      ['a', { fx: 0.1, fy: 0.1, fw: 0.1, fh: 0.1 }],
      ['b', { fx: 0.6, fy: 0.5, fw: 0.1, fh: 0.1 }]
    ])
    const wrapper = await mountSuspended(SharedBoardElement, {
      props: { element: element({ kind: 'arrow', fx: 0.2, fy: 0.15, fw: 0.4, fh: 0.4, from: { id: 'a' }, to: { id: 'b' }, content: 'go' }), boxes }
    })
    const svg = wrapper.find('svg[viewBox]')
    expect(svg.exists()).toBe(true)
    expect(svg.find('path[marker-end]').attributes('d')).toMatch(/ Q/)
    expect(wrapper.text()).toContain('go')
  })

  it('falls back to the stored line when an end is gone', async () => {
    const wrapper = await mountSuspended(SharedBoardElement, {
      props: { element: element({ kind: 'arrow', dir: 'h', from: { id: 'a' }, to: { id: 'gone' } }), boxes: new Map() }
    })
    expect(wrapper.find('svg[viewBox]').exists()).toBe(false)
    expect(wrapper.find('line').exists()).toBe(true)
  })
})
