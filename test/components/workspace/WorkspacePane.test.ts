// One workspace pane: the horizontal track of that workspace's screens, sliding
// like OS workspaces. Two things here are structural rather than cosmetic:
//
//   * THE ACTIVE SCREEN IS PER-WINDOW. It is read through activeScreenIdFor, not
//     off the shared workspace object, so two monitors showing the same workspace
//     can sit on different screens.
//   * OFF-SCREEN PANES MUST NOT RUN WIDGETS. The pane provides its active flag to
//     every descendant so a backgrounded workspace renders placeholders instead of
//     live iframes — otherwise every workspace's widgets run at once.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import WorkspacePane from '~/components/workspace/WorkspacePane.vue'
import type { Workspace } from '~/composables/widgets/useDashboards'

const { state } = vi.hoisted(() => ({
  state: { activeScreenId: 'd2' }
}))

mockNuxtImport('useDashboards', () => () => ({
  activeScreenIdFor: () => state.activeScreenId
}))

const dash = (id: string, widgets = 0) => ({
  id,
  name: id,
  widgets: Array.from({ length: widgets }, (_, i) => ({ id: `${id}-w${i}`, title: '', fx: 0, fy: 0, fw: 1, fh: 1 }))
})

function workspace(ids: string[], widgets = 0): Workspace {
  return {
    id: 'ws1',
    name: 'Desk',
    dashboards: ids.map((id) => dash(id, widgets)),
    activeDashboardId: ids[0] ?? ''
  } as Workspace
}

beforeEach(() => {
  state.activeScreenId = 'd2'
})

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(WorkspacePane, {
    props: { workspace: workspace(['d1', 'd2', 'd3']), ...props },
    global: { stubs: { DashboardCanvas: true } }
  })

const track = (w: Awaited<ReturnType<typeof mount>>) => w.find('div')
const canvases = (w: Awaited<ReturnType<typeof mount>>) => w.findAllComponents({ name: 'DashboardCanvas' })

describe('WorkspacePane', () => {
  it('lays every screen out on one track', async () => {
    const wrapper = await mount()

    expect(canvases(wrapper)).toHaveLength(3)
    expect(track(wrapper).attributes('style')).toContain('width: 300%')
    expect(wrapper.findAll('section')[0]!.attributes('style')).toContain('width: 33.3333')
  })

  // The track slides rather than swapping content, which is what makes the
  // screen change read as a lateral move.
  it('slides the track to the active screen', async () => {
    const wrapper = await mount()

    // Second of three: one third of the track's own width.
    expect(track(wrapper).attributes('style')).toContain('translateX(-33.3333')
  })

  it('sits at the origin for the first screen', async () => {
    state.activeScreenId = 'd1'
    const wrapper = await mount()

    expect(track(wrapper).attributes('style')).toContain('translateX(-0%)')
  })

  // Per-window state can point at a screen this workspace no longer has (it was
  // deleted in another window); falling back to the first beats sliding off the
  // end into a blank pane.
  it('falls back to the first screen when the stored one is gone', async () => {
    state.activeScreenId = 'deleted'
    const wrapper = await mount()

    expect(track(wrapper).attributes('style')).toContain('translateX(-0%)')
  })

  // Only one screen is visible; the rest must not think they are.
  it('marks exactly the visible screen as active', async () => {
    const wrapper = await mount()

    expect(canvases(wrapper).map(c => c.props('active'))).toEqual([false, true, false])
  })

  // The canvas ANDs its own flag with the pane's — a backgrounded workspace's
  // "active" screen still must not run live iframes.
  it('is active by default and can be backgrounded', async () => {
    const foreground = await mount()
    expect(foreground.props('active')).toBe(true)

    const background = await mount({ active: false })
    expect(background.props('active')).toBe(false)
    // A backgrounded pane keeps only the screen it is on (the one a workspace switch
    // slides in); the screen flag is about position within the pane, not about running.
    expect(canvases(background).map(c => c.props('active'))).toEqual([true])
    expect(background.findAll('section')).toHaveLength(3)
  })

  // A brand-new workspace has one screen; the track maths must not divide by zero.
  it('handles a single-screen workspace', async () => {
    state.activeScreenId = 'only'
    const wrapper = await mount({ workspace: workspace(['only']) })

    expect(track(wrapper).attributes('style')).toContain('width: 100%')
    expect(track(wrapper).attributes('style')).toContain('translateX(-0%)')
  })
})

// Screens outside the live budget (~/widgets/screenBudget) keep their boxes but not
// their runtimes, and leave layout entirely. The test environment reports a small
// device (no hardwareConcurrency / deviceMemory), so the budget is 6 widgets.
describe('WorkspacePane live budget', () => {
  it('keeps small neighbours live and parks a screen that does not fit', async () => {
    // 4 widgets each: the active screen is free, one neighbour fits in 6, the other does not.
    state.activeScreenId = 'd2'
    const wrapper = await mount({ workspace: workspace(['d1', 'd2', 'd3'], 4) })

    const sections = wrapper.findAll('section')
    expect(sections[1]!.classes()).not.toContain('screen-dormant')
    // The nearer neighbour on the right is considered first (next, then prev).
    expect(sections[2]!.classes()).not.toContain('screen-dormant')
    expect(sections[0]!.classes()).toContain('screen-dormant')
  })

  it('never parks a screen that holds no widgets', async () => {
    state.activeScreenId = 'd1'
    const wrapper = await mount({ workspace: workspace(['d1', 'd2', 'd3', 'd4'], 0) })

    for (const s of wrapper.findAll('section')) expect(s.classes()).not.toContain('screen-dormant')
  })

  it('lifts dormancy from every screen a slide passes over, and brings the target live at once', async () => {
    state.activeScreenId = 'd1'
    const wrapper = await mount({ workspace: workspace(['d1', 'd2', 'd3', 'd4'], 8) })
    // 8 widgets each with a budget of 6: nothing but the active screen is live — and
    // only the live screens get a canvas at all.
    expect(wrapper.findAll('section').map(s => s.classes().includes('screen-dormant'))).toEqual([false, true, true, true])
    expect(canvases(wrapper)).toHaveLength(1)

    state.activeScreenId = 'd4'
    await wrapper.setProps({ workspace: workspace(['d1', 'd2', 'd3', 'd4'], 8) })
    await wrapper.vm.$nextTick()
    // Mid-slide: d2 and d3 are on the way, d4 is the destination and has its canvas now;
    // d1 keeps its runtimes until the slide has ended and the browser is idle.
    expect(wrapper.findAll('section').map(s => s.classes().includes('screen-dormant'))).toEqual([false, false, false, false])
    expect(canvases(wrapper).map(c => c.props('dashboard').id)).toEqual(['d1', 'd4'])
  })

  // The first screen waits out the grace period. Each one after it is the next idle
  // slice — calling the scheduler again would add another 20s to every screen.
  it('evicts the screens after the first on the next idle slice', async () => {
    const requestIdle = window.requestIdleCallback
    const cancelIdle = window.cancelIdleCallback
    Reflect.deleteProperty(window, 'requestIdleCallback')
    Reflect.deleteProperty(window, 'cancelIdleCallback')
    vi.useFakeTimers()
    try {
      state.activeScreenId = 'd1'
      const ids = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6']
      const wrapper = await mount({ workspace: workspace(ids, 3) })
      expect(canvases(wrapper).map(c => c.props('dashboard').id)).toEqual(['d1', 'd2', 'd3'])

      state.activeScreenId = 'd6'
      await wrapper.setProps({ workspace: workspace(ids, 3) })
      await wrapper.vm.$nextTick()
      // d1 stays (it was just shown), d5 fits beside d6, and d2 and d3 are the ones to let go.
      expect(canvases(wrapper)).toHaveLength(5)

      await vi.advanceTimersByTimeAsync(20_000 + 1_500)
      await wrapper.vm.$nextTick()
      expect(canvases(wrapper)).toHaveLength(4)

      await vi.advanceTimersByTimeAsync(1_500)
      await wrapper.vm.$nextTick()
      expect(canvases(wrapper)).toHaveLength(3)
    } finally {
      vi.useRealTimers()
      window.requestIdleCallback = requestIdle
      window.cancelIdleCallback = cancelIdle
    }
  })
})

