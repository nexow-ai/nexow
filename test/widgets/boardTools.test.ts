import { describe, expect, it } from 'vitest'
import { framesInReadingOrder, searchBoard } from '~/widgets/dashboards/canvas/useBoardTools'
import { normalizeRotation, parseStrokePoints } from '~/utils/dashboard/boardElement'
import { strokePath } from '~/utils/dashboard/boardShapes'
import type { BoardElement } from '~/utils/dashboard/boardElement'
import type { Widget } from '~/widgets/dashboards/types'

const frame = (id: string, fx: number, fy: number, fh = 0.4) => ({ id, kind: 'frame', fx, fy, fw: 0.4, fh })

describe('board tools', () => {
  it('orders frames like reading: rows top to bottom, each left to right', () => {
    const els = [frame('c', 0, 0.6), frame('b', 0.5, 0.05), frame('a', 0, 0), frame('d', 0.5, 0.65), { id: 'n', kind: 'note', fx: 0, fy: 0, fw: 0.1, fh: 0.1 }]
    expect(framesInReadingOrder(els)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('finds text, link URLs and widget titles, top to bottom', () => {
    const els = [
      { id: 'n', kind: 'note', fx: 0, fy: 0.5, fw: 0.1, fh: 0.1, content: 'Battery costs' },
      { id: 'l', kind: 'link', fx: 0, fy: 0.1, fw: 0.1, fh: 0.1, content: 'Report', src: 'https://example.com/battery' },
      { id: 'x', kind: 'note', fx: 0, fy: 0, fw: 0.1, fh: 0.1, content: 'other' }
    ] as BoardElement[]
    const widgets = [{ id: 'w', title: 'Battery prices', fx: 0, fy: 0.3, fw: 0.2, fh: 0.2 }, { id: 'h', title: 'battery (hidden)', hidden: true, fx: 0, fy: 0, fw: 0.1, fh: 0.1 }] as Widget[]
    expect(searchBoard('BATTERY', els, widgets).map((h) => h.id)).toEqual(['l', 'w', 'n'])
    expect(searchBoard('  ', els, widgets)).toEqual([])
  })

  it('normalizes rotations and stroke points', () => {
    expect(normalizeRotation(370)).toBe(10)
    expect(normalizeRotation(-190)).toBe(170)
    expect(normalizeRotation(360)).toBeUndefined()
    expect(parseStrokePoints([0, 0, 2, -1])).toEqual([0, 0, 1, 0])
    expect(parseStrokePoints([0, 0, 1])).toBeUndefined()
    expect(parseStrokePoints([0, 0, 'x', 1])).toBeUndefined()
    // A huge stroke is thinned, never refused.
    expect(parseStrokePoints(Array.from({ length: 5000 }, (_, i) => (i % 100) / 100))!.length).toBeLessThanOrEqual(2000)
  })

  it('draws a stroke through its points, scaled to the box', () => {
    expect(strokePath([0, 0, 0.5, 1, 1, 0], 100, 50)).toBe('M0,0 Q50,50 75,25 L100,0')
    expect(strokePath([0, 0], 10, 10)).toBe('')
  })
})
