// The floating reaction/sticker layer on a public profile. The live room feeds it a
// short-lived list of events; the component's whole job is to render the RIGHT kind
// of mark at the sender's normalised coordinates. The branch that matters is
// reaction (raw emoji) vs sticker (a registry lookup) — and a sticker id the
// registry has never heard of must still render something labelled rather than a
// broken image with an empty alt.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ProfileLiveReactions from '~/components/account/ProfileLiveReactions.vue'
import type { ProfileFloatingEvent } from '~/composables/account/useProfileLiveRoom'

const mount = (events: ProfileFloatingEvent[]) =>
  mountSuspended(ProfileLiveReactions, { props: { events } })

describe('AccountProfileLiveReactions', () => {
  it('renders an inert overlay when nothing is in flight', async () => {
    const wrapper = await mount([])
    expect(wrapper.findAll('.float-item')).toHaveLength(0)
    const layer = wrapper.find('div')
    expect(layer.classes()).toContain('pointer-events-none')
    expect(layer.attributes('aria-hidden')).toBe('true')
  })

  it('renders a reaction as its emoji at the sender coordinates', async () => {
    const wrapper = await mount([
      { id: 1, kind: 'reaction', emoji: '🔥', x: 0.4, y: 0.75 }
    ])
    const item = wrapper.find('.float-item')
    expect(item.attributes('style')).toContain('left: 40%')
    expect(item.attributes('style')).toContain('top: 75%')

    const emoji = wrapper.find('.float-emoji')
    expect(emoji.exists()).toBe(true)
    expect(emoji.text()).toBe('🔥')
    // A reaction is text, never an image.
    expect(wrapper.find('img').exists()).toBe(false)
  })

  it('resolves a sticker id through the registry for both src and alt', async () => {
    const wrapper = await mount([
      { id: 2, kind: 'sticker', stickerId: 'rocket', x: 0.1, y: 0.2 }
    ])
    const img = wrapper.find('img.float-sticker')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('/stickers/rocket.svg')
    expect(img.attributes('alt')).toBe('Rocket')
    expect(wrapper.find('.float-emoji').exists()).toBe(false)
  })

  it('falls back to the raw id when the sticker is not in the registry', async () => {
    const wrapper = await mount([
      { id: 3, kind: 'sticker', stickerId: 'from-a-newer-build', x: 0.5, y: 0.5 }
    ])
    const img = wrapper.find('img.float-sticker')
    expect(img.exists()).toBe(true)
    // No src to load, but the mark is still identifiable rather than blank.
    expect(img.attributes('src')).toBeUndefined()
    expect(img.attributes('alt')).toBe('from-a-newer-build')
  })

  it('renders a mixed burst in order and drops events as they expire', async () => {
    const events: ProfileFloatingEvent[] = [
      { id: 10, kind: 'reaction', emoji: '❤️', x: 0.2, y: 0.2 },
      { id: 11, kind: 'sticker', stickerId: 'star', x: 0.3, y: 0.3 },
      { id: 12, kind: 'reaction', emoji: '🎉', x: 0.4, y: 0.4 }
    ]
    const wrapper = await mount(events)
    expect(wrapper.findAll('.float-item')).toHaveLength(3)
    expect(wrapper.findAll('.float-emoji').map((n) => n.text())).toEqual(['❤️', '🎉'])
    expect(wrapper.findAll('img.float-sticker')).toHaveLength(1)

    // The room prunes each event ~2.6s after it lands; the layer must follow.
    await wrapper.setProps({ events: [events[1]!] })
    expect(wrapper.findAll('.float-item')).toHaveLength(1)
    expect(wrapper.find('img.float-sticker').attributes('alt')).toBe('Star')

    await wrapper.setProps({ events: [] })
    expect(wrapper.findAll('.float-item')).toHaveLength(0)
  })
})
