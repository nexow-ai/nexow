// The remote-cursor overlay on a public profile. It is a presentational layer over
// the live room, and everything that matters about it is positional: each visitor's
// normalised (0..1) coordinates have to land as percentages so the arrow sits where
// the sender's pointer is regardless of viewport size, each cursor has to carry the
// sender's colour and name, and the whole layer must stay non-interactive and
// invisible to screen readers — it floats over the real profile content.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ProfileLiveCursors from '~/components/account/ProfileLiveCursors.vue'
import type { ProfileRemoteCursor } from '~/composables/account/useProfileLiveRoom'

function cursor(over: Partial<ProfileRemoteCursor> = {}): ProfileRemoteCursor {
  return {
    userId: 'u-1',
    name: 'Ada',
    avatar: null,
    color: '#f97316',
    x: 0.25,
    y: 0.5,
    updatedAt: 1_700_000_000_000,
    ...over
  }
}

const mount = (cursors: ProfileRemoteCursor[]) =>
  mountSuspended(ProfileLiveCursors, { props: { cursors } })

describe('AccountProfileLiveCursors', () => {
  it('renders nothing but the overlay when no one else is looking', async () => {
    const wrapper = await mount([])
    expect(wrapper.findAll('.remote-cursor')).toHaveLength(0)
    const layer = wrapper.find('div')
    // The layer always exists so it can never re-mount mid-session, but it must
    // not eat clicks meant for the profile underneath, nor be read aloud.
    expect(layer.classes()).toContain('pointer-events-none')
    expect(layer.attributes('aria-hidden')).toBe('true')
  })

  it('places each cursor at its normalised coordinates as percentages', async () => {
    const wrapper = await mount([
      cursor({ userId: 'u-1', x: 0.25, y: 0.5 }),
      cursor({ userId: 'u-2', name: 'Grace', x: 0, y: 1, color: '#22c55e' })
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
      cursor({ userId: 'u-1', name: 'Ada', color: '#f97316' }),
      cursor({ userId: 'u-2', name: 'Grace', color: '#3b82f6' })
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
    expect(wrapper.findAll('svg')).toHaveLength(2)
  })

  it('shows a visitor avatar when they have one and still names them when they do not', async () => {
    const wrapper = await mount([
      cursor({ userId: 'u-1', name: 'Ada', avatar: 'https://cdn.test/ada.png' }),
      cursor({ userId: 'u-2', name: 'Grace', avatar: null })
    ])
    const img = wrapper.find('img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('https://cdn.test/ada.png')
    expect(img.attributes('alt')).toBe('Ada')
    // The avatar-less visitor gets no broken image, only their name chip.
    expect(wrapper.findAll('img')).toHaveLength(1)
    expect(wrapper.text()).toContain('Grace')
  })

  it('re-keys by user so an updated roster swaps cursors instead of stacking them', async () => {
    const wrapper = await mount([cursor({ userId: 'u-1', name: 'Ada' })])
    expect(wrapper.findAll('.remote-cursor')).toHaveLength(1)

    await wrapper.setProps({
      cursors: [cursor({ userId: 'u-1', name: 'Ada', x: 0.9, y: 0.1 })]
    })
    const nodes = wrapper.findAll('.remote-cursor')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]!.attributes('style')).toContain('left: 90%')

    // A visitor leaving takes their cursor with them.
    await wrapper.setProps({ cursors: [] })
    expect(wrapper.findAll('.remote-cursor')).toHaveLength(0)
  })
})
