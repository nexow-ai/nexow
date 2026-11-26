import { describe, expect, it } from 'vitest'
import { snapBox } from '~/utils/dashboard/boardSnap'

describe('snapBox', () => {
  const other = { fx: 0.5, fy: 0.5, fw: 0.2, fh: 0.2 }
  const thr = { x: 0.01, y: 0.01 }

  it('pulls a near edge onto a neighbour edge and reports the guide', () => {
    const s = snapBox({ fx: 0.505, fy: 0.1, fw: 0.1, fh: 0.1 }, [other], thr)
    expect(s.dx).toBeCloseTo(-0.005)
    expect(s.gx).toBe(0.5)
    expect(s.gy).toBeUndefined()
  })

  it('snaps centres to centres', () => {
    // moving centre-y 0.597 vs other centre-y 0.6
    const s = snapBox({ fx: 0.1, fy: 0.547, fw: 0.1, fh: 0.1 }, [other], thr)
    expect(s.dy).toBeCloseTo(0.003)
    expect(s.gy).toBeCloseTo(0.6)
  })

  it('leaves a box alone when nothing is within reach', () => {
    expect(snapBox({ fx: 0.1, fy: 0.1, fw: 0.05, fh: 0.05 }, [other], thr)).toEqual({ dx: 0, dy: 0 })
    expect(snapBox({ fx: 0.1, fy: 0.1, fw: 0.05, fh: 0.05 }, [], thr)).toEqual({ dx: 0, dy: 0 })
  })
})
