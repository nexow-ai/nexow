// The shared remote-cursor overlay, used by both live surfaces (a public profile
// page and a collaborative screen).
//
// Everything that matters about it is positional or protective: normalised (0..1)
// coordinates have to land as percentages so an arrow sits where the sender's
// pointer is regardless of viewport size, each cursor carries the sender's colour
// and name, and the layer must stay non-interactive and invisible to screen
// readers — it floats over real content, including widget iframes, so a layer that
// swallowed clicks would read as "the app has frozen".

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LiveCursors from '~/components/collab/LiveCursors.vue'
import type { LiveCursor } from '~/utils/liveCursor'

function cursor(over: Partial<LiveCursor> = {}): LiveCursor {
  return {
    id: 'u-1',
    name: 'Ada',
    avatar: null,
    color: '#f97316',
    x: 0.25,
    y: 0.5,
    ...over
  }
}

const mount = (cursors: LiveCursor[], props: Record<string, unknown> = {}) =>
  mountSuspended(LiveCursors, { props: { cursors, ...props } })

describe('CollabLiveCursors', () => {
  it('renders nothing but the overlay when no one else is looking', async () => {
    const wrapper = await mount([])
    expect(wrapper.findAll('.remote-cursor')).toHaveLength(0)
    const layer = wrapper.find('div')
    // The layer always exists so it can never re-mount mid-session, but it must
    // not eat clicks meant for the content underneath, nor be read aloud.
    expect(layer.classes()).toContain('pointer-events-none')
    expect(layer.attributes('aria-hidden')).toBe('true')
  })

  it('places each cursor at its normalised coordinates as percentages', async () => {
    const wrapper = await mount([
      cursor({ id: 'u-1', x: 0.25, y: 0.5 }),
      cursor({ id: 'u-2', name: 'Grace', x: 0, y: 1, color: '#22c55e' })
    ])
    const nodes = wrapper.findAll('.remote-cursor')
    expect(nodes).toHaveLength(2)

    const first = nodes[0]!.attributes('style') ?? ''
    expect(first).toContain('left: 25%')
    expect(first).toContain('top: 50%')

    // The edges are the interesting case: 0 and 1 must not be dropped as falsy.
    const second = nodes[1]!.attributes('style') ?? ''
    expect(second).toContain('left: 0%')
    expect(second).toContain('top: 100%')
  })

  it('tints each cursor with the sender colour and labels it with their name', async () => {
    const wrapper = await mount([
      cursor({ id: 'u-1', name: 'Ada', color: '#f97316' }),
      cursor({ id: 'u-2', name: 'Grace', color: '#3b82f6' })
    ])
    const nodes = wrapper.findAll('.remote-cursor')
    // The colour drives the arrow, the chip border and the chip background through
    // one custom property — one sender, one colour everywhere.
    expect(nodes[0]!.attributes('style')).toContain('--cursor-color: #f97316')
    expect(nodes[1]!.attributes('style')).toContain('--cursor-color: #3b82f6')

    expect(wrapper.findAll('.cursor-chip')).toHaveLength(2)
    expect(wrapper.text()).toContain('Ada')
    expect(wrapper.text()).toContain('Grace')
    // Each cursor draws its own pointer glyph.
    expect(wrapper.findAll('svg').length).toBeGreaterThanOrEqual(2)
  })

  it('shows an avatar when they have one and still names them when they do not', async () => {
    const wrapper = await mount([
      cursor({ id: 'u-1', name: 'Ada', avatar: 'https://cdn.test/ada.png' }),
      cursor({ id: 'u-2', name: 'Grace', avatar: null })
    ])
    const img = wrapper.find('img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('https://cdn.test/ada.png')
    expect(img.attributes('alt')).toBe('Ada')
    // The avatar-less person gets no broken image, only their name chip.
    expect(wrapper.findAll('img')).toHaveLength(1)
    expect(wrapper.text()).toContain('Grace')
  })

  it('re-keys by id so an updated roster swaps cursors instead of stacking them', async () => {
    const wrapper = await mount([cursor({ id: 'u-1', name: 'Ada' })])
    expect(wrapper.findAll('.remote-cursor')).toHaveLength(1)

    await wrapper.setProps({ cursors: [cursor({ id: 'u-1', name: 'Ada', x: 0.9, y: 0.1 })] })
    const nodes = wrapper.findAll('.remote-cursor')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]!.attributes('style')).toContain('left: 90%')

    // Someone leaving takes their cursor with them.
    await wrapper.setProps({ cursors: [] })
    expect(wrapper.findAll('.remote-cursor')).toHaveLength(0)
  })

  it('drops the name chips when the caller only wants the arrows', async () => {
    const wrapper = await mount([cursor({ name: 'Ada' })], { labels: false })
    expect(wrapper.findAll('.remote-cursor')).toHaveLength(1)
    expect(wrapper.findAll('.cursor-chip')).toHaveLength(0)
    expect(wrapper.text()).not.toContain('Ada')
  })

  it('lets the caller size the layer, because fractions mean whatever its box means', async () => {
    // The canvas passes a size.w × size.h box (fractions there are relative to the
    // viewport, not the scrollable content), so a hardcoded inset-0 would put every
    // cursor in the wrong place on a scrollable screen.
    const wrapper = await mount([], { layerClass: 'absolute left-0 top-0 overflow-visible' })
    const layer = wrapper.find('div')
    expect(layer.classes()).toContain('overflow-visible')
    expect(layer.classes()).toContain('pointer-events-none')
    expect(layer.classes()).not.toContain('inset-0')
  })

  it('marks a watcher and a builder with their own glyph', async () => {
    const wrapper = await mount([
      cursor({ id: 'u-1', glyph: 'eye' }),
      cursor({ id: 'u-2', glyph: 'sparkles' }),
      cursor({ id: 'u-3' })
    ])
    const html = wrapper.html()
    expect(html).toContain('i-lucide-eye')
    expect(html).toContain('i-lucide-sparkles')
    // An ordinary pointer carries no mark at all.
    expect(wrapper.findAll('.cursor-chip')).toHaveLength(3)
  })
})
