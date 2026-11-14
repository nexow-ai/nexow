// The maths behind the DAO's charts: an axis must end on a clean number, a ballot's
// momentum must replay the votes in the order they landed, and "votes to pass" is a
// share of EVERY vote that exists, not of the turnout.

import { describe, expect, it } from 'vitest'
import { compact, momentum, niceMax, ticks, votesToPass } from '~/dao/charts'

describe('axis maxima and ticks', () => {
  it('rounds up to a clean number', () => {
    expect(niceMax(0)).toBe(1)
    expect(niceMax(7)).toBe(10)
    expect(niceMax(12)).toBe(20)
    expect(niceMax(23)).toBe(25)
    expect(niceMax(41)).toBe(50)
    expect(niceMax(980)).toBe(1000)
  })

  it('ticks only on clean steps, dropping a tick rather than drawing a dirty one', () => {
    expect(ticks(20, 2)).toEqual([0, 10, 20])
    expect(ticks(25, 2)).toEqual([0, 25])
    expect(ticks(1, 2)).toEqual([0, 1])
    expect(ticks(50, 2)).toEqual([0, 25, 50])
  })

  it('writes small numbers in full and big ones compact', () => {
    expect(compact(1284)).toBe((1284).toLocaleString())
    expect(compact(98_000)).toMatch(/98/)
    expect(compact(98_000)).not.toBe((98_000).toLocaleString())
  })
})

describe('a ballot\'s momentum', () => {
  const start = Date.parse('2026-11-13T12:00:00Z')
  const end = start + 180_000
  const at = (s: number) => new Date(start + s * 1000).toISOString()

  it('replays the votes in the order they landed, from zero at the opening', () => {
    const points = momentum([
      { createdAt: at(60), choice: 'deny', weight: 3 },
      { createdAt: at(10), choice: 'approve', weight: 8 },
      { createdAt: at(90), choice: 'approve', weight: 1 }
    ], start, end)

    expect(points).toEqual([
      { t: start, yes: 0, no: 0 },
      { t: start + 10_000, yes: 8, no: 0 },
      { t: start + 60_000, yes: 8, no: 3 },
      { t: start + 90_000, yes: 9, no: 3 }
    ])
  })

  it('leaves the council\'s vetoes out of the tally and clamps stragglers into the window', () => {
    const points = momentum([
      { createdAt: at(-30), choice: 'approve', weight: 2 },
      { createdAt: at(30), choice: 'veto', weight: 1 },
      { createdAt: at(400), choice: 'deny', weight: 5 }
    ], start, end)

    expect(points.map(p => p.t)).toEqual([start, start, end])
    expect(points.at(-1)).toEqual({ t: end, yes: 2, no: 5 })
  })
})

describe('votes to pass', () => {
  it('is a share of every vote that exists, rounded up', () => {
    expect(votesToPass(5, 412)).toBe(21)
    expect(votesToPass(10, 9)).toBe(1)
  })

  it('is unknown without a threshold or any voting power', () => {
    expect(votesToPass(null, 100)).toBeNull()
    expect(votesToPass(5, 0)).toBeNull()
  })
})
