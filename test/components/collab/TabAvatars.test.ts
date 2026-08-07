// The collaborator stack that lives inside a screen tab.
//
// The load-bearing assertion here is MIRROR PARITY. The header decides which
// tabs fit by measuring a hidden mirror row; if the live row and the mirror row
// disagree about a tab's width, unrelated screens get pushed into the overflow
// popover for no visible reason. happy-dom can't do real layout, so parity is
// asserted the way it is actually guaranteed: both rows declare the same
// explicit width, computed from the collaborator count alone.
//
// The second assertion is about a real Nuxt UI trap: UAvatarGroup injects its
// negative margin onto its rendered CHILDREN. If a UTooltip took that slot and
// rendered as-child, the margin would land on nothing and the overlap would
// collapse. Hence UChip on the outside — and hence a test that the outermost
// child is a real element carrying the group's class.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TabAvatars from '~/components/collab/TabAvatars.vue'
import type { CollabPresence, CollabPresenceState } from '~/collab/presence'
import { stackWidthPx } from '~/collab/tabAvatars'

function entry(
  id: string,
  state: CollabPresenceState = 'viewing',
  over: Partial<CollabPresence> = {}
): { person: CollabPresence; state: CollabPresenceState } {
  return {
    state,
    person: {
      id,
      username: id,
      name: id.toUpperCase(),
      avatar: null,
      color: '#f97316',
      role: 'editor',
      here: state !== 'away',
      actedAt: 0,
      seenAt: 0,
      ...over
    }
  }
}

const mount = (people: ReturnType<typeof entry>[], props: Record<string, unknown> = {}) =>
  mountSuspended(TabAvatars, { props: { people, ...props } })

/** The stack's declared width, in px, from whichever root it rendered. */
function widthOf(html: string): string | null {
  return /width:\s*([\d.]+px)/.exec(html)?.[1] ?? null
}

describe('CollabTabAvatars', () => {
  it('declares a width that depends only on the collaborator count', async () => {
    const one = await mount([entry('a')])
    const two = await mount([entry('a'), entry('b')])
    expect(widthOf(one.html())).toBe(`${stackWidthPx(1)}px`)
    expect(widthOf(two.html())).toBe(`${stackWidthPx(2)}px`)
  })

  it('renders the same width in the mirror row as in the live row', async () => {
    const people = [entry('a'), entry('b'), entry('c'), entry('d')]
    const live = await mount(people, { max: 2 })
    const mirror = await mount(people, { max: 2, mirror: true })
    expect(widthOf(mirror.html())).toBe(widthOf(live.html()))
    // Four people at max 2 is two faces plus a "+2" — three circles.
    expect(widthOf(live.html())).toBe(`${stackWidthPx(3)}px`)
  })

  it('collapses the overflow into a +N bubble', async () => {
    const wrapper = await mount([entry('a'), entry('b'), entry('c'), entry('d'), entry('e')], { max: 2 })
    expect(wrapper.text()).toContain('+3')
  })

  it('keeps the negative margin on a real element, so the overlap survives', async () => {
    // If a tooltip rendering as-child took the group's injected class, the
    // avatars would sit side by side instead of stacking.
    const wrapper = await mount([entry('a'), entry('b')])
    const group = wrapper.find('.inline-flex.flex-row-reverse')
    expect(group.exists()).toBe(true)
    const stacked = Array.from(group.element.children) as HTMLElement[]
    expect(stacked.length).toBeGreaterThanOrEqual(2)
    for (const child of stacked) {
      expect(child.className, child.outerHTML.slice(0, 120)).toMatch(/-me-/)
    }
  })

  it('is inert, so it cannot fight the tab it lives in', async () => {
    // The tab is already draggable, click-to-activate and dblclick-to-rename.
    const wrapper = await mount([entry('a')])
    expect(wrapper.find('.pointer-events-none').exists()).toBe(true)
    expect(wrapper.findAll('button')).toHaveLength(0)
  })

  it('names each person and their state for a screen reader', async () => {
    const wrapper = await mount([entry('a')])
    expect(wrapper.attributes('aria-label')).toContain('1')
    expect(wrapper.attributes('aria-hidden')).toBeUndefined()
  })

  it('says nothing at all in the mirror row', async () => {
    // An aria-hidden measuring row must not own a label a reader could reach,
    // nor a tooltip that could take a hover.
    const wrapper = await mount([entry('a')], { mirror: true })
    expect(wrapper.attributes('aria-hidden')).toBe('true')
    expect(wrapper.attributes('aria-label')).toBeUndefined()
  })

  it('falls back to a count chip when the header runs out of room', async () => {
    const wrapper = await mount([entry('a'), entry('b'), entry('c')], { mode: 'count' })
    expect(wrapper.text()).toContain('3')
    // No avatars at all in count mode — that is the point of the fallback.
    expect(wrapper.findAll('img')).toHaveLength(0)
  })

  it('dims someone who is present but looking elsewhere', async () => {
    const wrapper = await mount([entry('a', 'away'), entry('b', 'editing')])
    // Away is the one state with no status dot: they are in the session, not on
    // the screen, and a coloured dot would claim otherwise.
    expect(wrapper.html()).toContain('grayscale')
  })
})
