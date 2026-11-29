// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { planBoardPaste } from '~/widgets/dashboards/canvas/useBoardClipboard'

describe('planBoardPaste', () => {
  it('offsets copies, rebinds connectors inside the set and keeps outside targets', () => {
    const adds = planBoardPaste([
      { id: 'a', kind: 'rect', fx: 0.1, fy: 0.1, fw: 0.1, fh: 0.1, locked: true },
      { id: 'c', kind: 'arrow', fx: 0, fy: 0, fw: 0.1, fh: 0.1, from: { id: 'a', side: 'r' }, to: { id: 'outside' } },
      { id: 'f', kind: 'line', fx: 0, fy: 0, fw: 0.1, fh: 0.1, from: { id: 'a' }, to: { x: 0.5, y: 0.5 } }
    ])
    expect(adds[0]!.ref).toBe('a')
    expect(adds[0]!.element.fx).toBeCloseTo(0.12)
    expect(adds[0]!.element.fy).toBeCloseTo(0.12)
    // The copy is never locked, even when the original was.
    expect(adds[0]!.element.locked).toBeUndefined()
    expect(adds[1]!.element.from).toEqual({ id: 'ref:a', side: 'r' })
    expect(adds[1]!.element.to).toEqual({ id: 'outside' })
    const free = adds[2]!.element.to as { x: number; y: number }
    expect(free.x).toBeCloseTo(0.52)
    expect(free.y).toBeCloseTo(0.52)
  })
})
