// CommunityTileResizeGrip — the sizing handle on a span-grid tile. It owns no
// state the user can see; everything it promises is in what it emits, and every
// emit here exists because dragging alone can't reach every size:
//
//   a real drag  → resize-start, live deltas, resize-end(true) and NO tap
//   a press that never moved → resize-end(false) THEN tap (cycle the size)
//   a cancelled pointer (scroll takeover) → resize-end(false) and NO tap
//   arrow keys   → one-axis steps; Enter/Space → tap
//
// The header calls out the last one specifically: a cancel treated as a tap
// would resize a tile the user only tried to scroll past.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import TileResizeGrip from '~/components/community/TileResizeGrip.vue'

const mount = () => mountSuspended(TileResizeGrip)

function grip(wrapper: VueWrapper) {
  return wrapper.find('button')
}

async function press(wrapper: VueWrapper, x = 0, y = 0) {
  await grip(wrapper).trigger('pointerdown', {
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    clientX: x,
    clientY: y
  })
}

async function move(wrapper: VueWrapper, x: number, y: number) {
  await grip(wrapper).trigger('pointermove', { pointerId: 1, clientX: x, clientY: y })
}

describe('CommunityTileResizeGrip', () => {
  it('labels itself and says how else it can be driven', async () => {
    const wrapper = await mount()
    expect(grip(wrapper).attributes('aria-label')).toBe('Resize tile')
    // Hint lives on UTooltip (stubbed as a titled wrapper in test/setup.ts).
    expect(wrapper.findComponent({ name: 'UTooltip' }).props('text')).toContain('arrow keys')
  })

  it('reports a drag as start → live deltas → commit', async () => {
    const wrapper = await mount()
    await press(wrapper, 100, 100)
    expect(wrapper.emitted('resize-start')).toHaveLength(1)
    expect(wrapper.emitted('resize-start')![0]![0]).toBe(grip(wrapper).element)

    await move(wrapper, 140, 130)
    expect(wrapper.emitted('resize')![0]![0]).toEqual({ dx: 40, dy: 30 })

    await grip(wrapper).trigger('pointerup')
    expect(wrapper.emitted('resize-end')).toEqual([[true]])
    expect(wrapper.emitted('tap')).toBeUndefined()
  })

  it('measures deltas from the press, not from the previous move', async () => {
    const wrapper = await mount()
    await press(wrapper, 10, 10)
    await move(wrapper, 30, 10)
    await move(wrapper, 60, 40)
    expect(wrapper.emitted('resize')![1]![0]).toEqual({ dx: 50, dy: 30 })
  })

  it('treats a press that barely wobbled as a tap, not a drag', async () => {
    const wrapper = await mount()
    await press(wrapper, 100, 100)
    // Within the 3px slop: a finger never lands perfectly still.
    await move(wrapper, 102, 101)
    await grip(wrapper).trigger('pointerup')
    expect(wrapper.emitted('resize-end')).toEqual([[false]])
    expect(wrapper.emitted('tap')).toHaveLength(1)
  })

  it('taps on a clean press with no movement at all', async () => {
    const wrapper = await mount()
    await press(wrapper)
    await grip(wrapper).trigger('pointerup')
    expect(wrapper.emitted('tap')).toHaveLength(1)
  })

  it('abandons a cancelled pointer without resizing anything', async () => {
    const wrapper = await mount()
    await press(wrapper, 5, 5)
    await grip(wrapper).trigger('pointercancel')
    expect(wrapper.emitted('resize-end')).toEqual([[false]])
    expect(wrapper.emitted('tap')).toBeUndefined()
  })

  it('ignores pointer traffic that never began with a press on it', async () => {
    const wrapper = await mount()
    await move(wrapper, 50, 50)
    await grip(wrapper).trigger('pointerup')
    await grip(wrapper).trigger('pointercancel')
    expect(wrapper.emitted('resize')).toBeUndefined()
    expect(wrapper.emitted('resize-end')).toBeUndefined()
    expect(wrapper.emitted('tap')).toBeUndefined()
  })

  it('ignores a right-click press', async () => {
    const wrapper = await mount()
    await grip(wrapper).trigger('pointerdown', {
      pointerId: 1,
      pointerType: 'mouse',
      button: 2,
      clientX: 0,
      clientY: 0
    })
    expect(wrapper.emitted('resize-start')).toBeUndefined()
  })

  it('still starts a touch press, where there is no button at all', async () => {
    const wrapper = await mount()
    await grip(wrapper).trigger('pointerdown', {
      pointerId: 1,
      pointerType: 'touch',
      button: -1,
      clientX: 0,
      clientY: 0
    })
    expect(wrapper.emitted('resize-start')).toHaveLength(1)
  })

  it('steps one axis at a time from the arrow keys', async () => {
    const wrapper = await mount()
    await grip(wrapper).trigger('keydown', { key: 'ArrowRight' })
    await grip(wrapper).trigger('keydown', { key: 'ArrowLeft' })
    await grip(wrapper).trigger('keydown', { key: 'ArrowDown' })
    await grip(wrapper).trigger('keydown', { key: 'ArrowUp' })
    expect(wrapper.emitted('step')!.map((call) => call[0])).toEqual([
      { dx: 1, dy: 0 },
      { dx: -1, dy: 0 },
      { dx: 0, dy: 1 },
      { dx: 0, dy: -1 }
    ])
  })

  it('cycles the size from Enter and Space, and leaves other keys alone', async () => {
    const wrapper = await mount()
    await grip(wrapper).trigger('keydown', { key: 'Enter' })
    await grip(wrapper).trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('tap')).toHaveLength(2)

    await grip(wrapper).trigger('keydown', { key: 'Tab' })
    expect(wrapper.emitted('tap')).toHaveLength(2)
    expect(wrapper.emitted('step')).toBeUndefined()
  })

  it('marks itself active for the length of a drag so the fade-out cannot hide it', async () => {
    const wrapper = await mount()
    expect(grip(wrapper).classes()).not.toContain('tile-grip--active')
    await press(wrapper)
    expect(grip(wrapper).classes()).toContain('tile-grip--active')
    await grip(wrapper).trigger('pointerup')
    expect(grip(wrapper).classes()).not.toContain('tile-grip--active')
  })
})
