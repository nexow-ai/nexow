// @vitest-environment node
// The state behind the "Add screens" loader. What is pinned here is what a user would
// otherwise see go wrong on the canvas:
//
//   - the centred loader counts what is STILL to come, and counts down as each
//     workspace settles whether it landed or not;
//   - a widget waits for its skeleton only once it is really on the layout, and stops
//     waiting when its own box mounts — not when the run ends;
//   - a skipped or failed workspace is counted as failed and never queues a skeleton;
//   - skeleton rects are the rects the boxes will take, and exist only for widgets the
//     canvas actually holds, so nothing can be left orphaned.
import { describe, it, expect } from 'vitest'
import {
  beginSeed,
  endSeed,
  idleSeedProgress,
  markSeedWidgetMounted,
  seedSkeletonRects,
  settleSeedWorkspace
} from '~/onboarding/exampleSeedProgress'
import type { PlannedWorkspace } from '~/onboarding/templateCategories'

const screen = (key: string, slugs: string[]) => ({ key, categoryId: key, part: 1, parts: 1, slugs })
const crypto: PlannedWorkspace = { id: 'crypto', icon: 'i', screens: [screen('predictions', ['a', 'b']), screen('defi', ['c'])] }
const focus: PlannedWorkspace = { id: 'focus', icon: 'i', screens: [screen('journal', ['d', 'e', 'f'])] }
const board = (...ids: string[]) => ({ widgets: ids.map((id) => ({ id })) })

describe('exampleSeedProgress', () => {
  it('starts with everything the plan holds still to come', () => {
    expect(idleSeedProgress().running).toBe(false)
    expect(beginSeed([crypto, focus])).toEqual({
      running: true, screens: 3, widgets: 6, failedScreens: 0, pendingWidgetIds: []
    })
  })

  it('counts down as a workspace lands and queues its widgets for a skeleton', () => {
    const state = settleSeedWorkspace(beginSeed([crypto, focus]), crypto, [board('w1', 'w2'), board('w3')])
    expect(state).toMatchObject({ running: true, screens: 1, widgets: 3, failedScreens: 0 })
    expect(state.pendingWidgetIds).toEqual(['w1', 'w2', 'w3'])
  })

  it('counts a skipped workspace as failed and queues nothing for it', () => {
    const state = settleSeedWorkspace(beginSeed([crypto, focus]), crypto, [])
    expect(state).toMatchObject({ screens: 1, widgets: 3, failedScreens: 2 })
    expect(state.pendingWidgetIds).toEqual([])
  })

  it('counts only the missing screens of a workspace that landed in part', () => {
    const state = settleSeedWorkspace(beginSeed([crypto]), crypto, [board('w1', 'w2')])
    expect(state.failedScreens).toBe(1)
    expect(state.pendingWidgetIds).toEqual(['w1', 'w2'])
  })

  it('stops waiting for a widget when its box mounts, and ignores every other mount', () => {
    const state = settleSeedWorkspace(beginSeed([crypto]), crypto, [board('w1', 'w2')])
    const next = markSeedWidgetMounted(state, 'w1')
    expect(next.pendingWidgetIds).toEqual(['w2'])
    // Same object back: an ordinary widget mounting must not touch the shared state.
    expect(markSeedWidgetMounted(next, 'someone-else')).toBe(next)
  })

  it('ends with nothing still to come, and what was never reached counted as failed', () => {
    const landed = settleSeedWorkspace(beginSeed([crypto, focus]), crypto, [board('w1', 'w2'), board('w3')])
    const ended = endSeed(landed)
    expect(ended).toMatchObject({ running: false, screens: 0, widgets: 0, failedScreens: 1 })
    // Mounting outlives the run: the boxes may still be on their way.
    expect(ended.pendingWidgetIds).toEqual(['w1', 'w2', 'w3'])
    expect(endSeed(settleSeedWorkspace(landed, focus, [board('w4')])).failedScreens).toBe(0)
  })

  it('a new run starts clean of the last one', () => {
    const stale = endSeed(settleSeedWorkspace(beginSeed([crypto]), crypto, [board('w1')]))
    expect(beginSeed([focus])).toEqual({ running: true, screens: 1, widgets: 3, failedScreens: 0, pendingWidgetIds: [] })
    expect(stale.pendingWidgetIds).toEqual(['w1'])
  })

  describe('seedSkeletonRects', () => {
    const widgets = [
      { id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 1 },
      { id: 'w2', fx: 0.5, fy: 0, fw: 0.5, fh: 0.5 },
      { id: 'other', fx: 0.5, fy: 0.5, fw: 0.5, fh: 0.5 }
    ]
    const size = { w: 1000, h: 600 }

    it('puts a skeleton at the rect each waiting widget will take', () => {
      expect(seedSkeletonRects(widgets, ['w1', 'w2'], size)).toEqual([
        { id: 'w1', x: 0, y: 0, w: 500, h: 600 },
        { id: 'w2', x: 500, y: 0, w: 500, h: 300 }
      ])
    })

    it('never draws one for a widget this screen does not hold', () => {
      // A failed or undone workspace: its ids may still be waiting, its widgets are gone.
      expect(seedSkeletonRects(widgets, ['gone', 'also-gone'], size)).toEqual([])
      expect(seedSkeletonRects([], ['w1'], size)).toEqual([])
    })

    it('draws nothing when no widget is waiting or the canvas is unmeasured', () => {
      expect(seedSkeletonRects(widgets, [], size)).toEqual([])
      expect(seedSkeletonRects(widgets, ['w1'], { w: 0, h: 0 })).toEqual([])
    })

    it('follows the reflow rects on a stacking canvas', () => {
      const reflow = new Map([['w1', { x: 0, y: 0, w: 390, h: 320 }]])
      // w2 has no stack slot yet, so it gets none rather than a rect from the wrong layout.
      expect(seedSkeletonRects(widgets, ['w1', 'w2'], { w: 390, h: 700 }, reflow)).toEqual([
        { id: 'w1', x: 0, y: 0, w: 390, h: 320 }
      ])
    })
  })
})
