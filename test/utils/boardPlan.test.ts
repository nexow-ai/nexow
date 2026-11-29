import { describe, expect, it } from 'vitest'
import { normalizeBoardOrigin } from '~/utils/dashboard/boardPlan'
import { planElementOps } from '~/copilot/canvasElements'
import type { BoardElement } from '~/utils/dashboard/boardElement'

const el = (o: Partial<BoardElement>): BoardElement => ({ id: 'e', kind: 'rect', fx: 0.1, fy: 0.1, fw: 0.1, fh: 0.1, ...o })

describe('normalizeBoardOrigin', () => {
  it('leaves a board on the origin alone', () => {
    const s = { widgets: [{ fx: 0, fy: 0 }], boardElements: [el({})] }
    expect(normalizeBoardOrigin(s)).toEqual({ dx: 0, dy: 0 })
    expect(s.boardElements[0]!.fx).toBe(0.1)
  })

  it('moves the whole screen right/down by what reached past the origin, keeping relative positions', () => {
    const s = {
      widgets: [{ fx: 0.5, fy: 0.2 }, { fx: 0.9, fy: 0.9, floating: true }],
      groups: [{ fx: 0.3, fy: 0.6 }],
      boardElements: [
        el({ id: 'a', fx: -0.3, fy: 0.4 }),
        el({ id: 'b', fx: 0.2, fy: 0.3 }),
        el({ id: 'c', kind: 'arrow', from: { id: 'a' }, to: { x: 0.1, y: -0.2 } })
      ]
    }
    const { dx, dy } = normalizeBoardOrigin(s)
    expect(dx).toBeCloseTo(0.32)
    expect(dy).toBeCloseTo(0.22)
    expect(s.boardElements[0]!.fx).toBeCloseTo(0.02)
    expect(s.boardElements[1]!.fx - s.boardElements[0]!.fx).toBeCloseTo(0.5)
    expect(s.widgets[0]).toEqual({ fx: 0.5 + dx, fy: 0.2 + dy })
    // A floating window sits over the view, not on the board.
    expect(s.widgets[1]).toMatchObject({ fx: 0.9, fy: 0.9 })
    expect(s.groups[0]!.fx).toBeCloseTo(0.3 + dx)
    expect(s.boardElements[2]!.to).toEqual({ x: 0.1 + dx, y: -0.2 + dy })
    expect(s.boardElements[2]!.from).toEqual({ id: 'a' })
  })

  it('lets the copilot place things left of the board (the host then shifts it)', () => {
    const plan = planElementOps([{ op: 'add', kind: 'note', content: 'before', x: -0.4, y: 0.1, w: 0.2, h: 0.1 }], [el({})])
    expect(plan.adds[0]!.element.fx).toBe(-0.4)
  })
})
