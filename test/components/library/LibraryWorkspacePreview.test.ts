// What a saved workspace looks like behind its line in the widgets panel: one
// wireframe per screen, side by side. Past the fourth each one is too small to
// read as a layout, so the rest become a count — a clipped fifth wireframe says
// less than "+3" does.
//
// Tested on its own because on the line it lives inside a popover, which only
// mounts its content once opened.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryWorkspacePreview from '~/components/library/WorkspacePreview.vue'
import type { ScreenPayload } from '~/marketplace/assetTypes'

const screen = (n = 1): ScreenPayload => ({
  title: 'S',
  widgets: Array.from({ length: n }, (_, i) => ({
    ref: `w${i}`, title: `W${i}`, code: '', fx: 0, fy: 0, fw: 1, fh: 1
  })),
  groups: [],
  links: []
})

const mount = (screens: ScreenPayload[]) =>
  mountSuspended(LibraryWorkspacePreview, { props: { screens } })

const wireframes = (w: Awaited<ReturnType<typeof mount>>) =>
  w.findAllComponents({ name: 'MarketplaceLayoutPreview' })

describe('LibraryWorkspacePreview', () => {
  it('draws one wireframe per screen', async () => {
    const wrapper = await mount([screen(2), screen(1)])

    expect(wireframes(wrapper)).toHaveLength(2)
    expect(wrapper.text()).not.toContain('+')
  })

  it('caps at four and counts the rest', async () => {
    const wrapper = await mount([screen(), screen(), screen(), screen(), screen(), screen()])

    expect(wireframes(wrapper)).toHaveLength(4)
    expect(wrapper.text()).toContain('+2')
  })

  it('takes a tighter cap when asked for one', async () => {
    const wrapper = await mountSuspended(LibraryWorkspacePreview, {
      props: { screens: [screen(), screen(), screen()], max: 2 }
    })

    expect(wireframes(wrapper)).toHaveLength(2)
    expect(wrapper.text()).toContain('+1')
  })

  // An entry saved with no screens renders an empty strip, not a "+0" chip.
  it('shows nothing at all for a workspace with no screens', async () => {
    const wrapper = await mount([])

    expect(wireframes(wrapper)).toHaveLength(0)
    expect(wrapper.text()).not.toContain('+')
  })
})
