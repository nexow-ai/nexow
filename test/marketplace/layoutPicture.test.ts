// A screen's publish picture is drawn from its widgets' stored previews, each in its box, the
// way the screen is laid out. Pinned here: where screens and boxes land, that a group is one
// box filled with the member it shows, that a box with no preview keeps its title, and that
// the door's picture is pending until it is drawn and has nothing to retake.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetGroup, AssetWidget, ScreenPayload } from '~/marketplace/assetTypes'
import {
  composeLayoutPicture,
  PICTURE_H,
  PICTURE_W,
  screenCells,
  screensPicture,
  screenTiles
} from '~/marketplace/layoutPicture'

const PREVIEW_A = 'data:image/jpeg;base64,YQ=='
const PREVIEW_TAB = 'data:image/jpeg;base64,dGFi'
const DRAWN = 'data:image/jpeg;base64,ZHJhd24='

function widget(ref: string, title: string, box: [number, number, number, number], extra: Partial<AssetWidget> = {}): AssetWidget {
  const [fx, fy, fw, fh] = box
  return { ref, title, fx, fy, fw, fh, code: 'export function render() {}', ...extra }
}

function group(ref: string, title: string, box: [number, number, number, number], members: string[], active?: string): AssetGroup {
  const [fx, fy, fw, fh] = box
  return { ref, title, fx, fy, fw, fh, layout: 'tabs', memberRefs: members, ...(active ? { activeMemberRef: active } : {}) }
}

function screen(widgets: AssetWidget[], groups: AssetGroup[] = []): ScreenPayload {
  return { title: 'Desk', widgets, groups, links: [] }
}

const DESK = screen(
  [
    widget('a', 'Prices', [0, 0, 0.5, 1]),
    widget('b', 'News', [0.5, 0, 0.5, 0.5]),
    widget('t1', 'Tab one', [0, 0, 1, 1], { groupRef: 'g' }),
    widget('t2', 'Tab two', [0, 0, 1, 1], { groupRef: 'g' })
  ],
  [group('g', 'Tabs', [0.5, 0.5, 0.5, 0.5], ['t1', 't2'], 't2')]
)

describe('screenCells', () => {
  it('fills the frame with one screen, sets two side by side at 16:10, and grids four', () => {
    expect(screenCells(1)).toEqual([{ x: 12, y: 12, w: PICTURE_W - 24, h: PICTURE_H - 24 }])

    const [left, right] = screenCells(2)
    expect(left!.w).toBe(right!.w)
    expect(left!.w / left!.h).toBeCloseTo(1.6)
    expect(left!.y).toBe(right!.y)
    expect(left!.y + left!.h / 2).toBeCloseTo(PICTURE_H / 2)
    expect(right!.x).toBeGreaterThan(left!.x + left!.w)

    const four = screenCells(9)
    expect(four).toHaveLength(4)
    expect(new Set(four.map((c) => c.x)).size).toBe(2)
    expect(new Set(four.map((c) => c.y)).size).toBe(2)
    expect(screenCells(0)).toEqual([])
  })
})

describe('screenTiles', () => {
  it('places free widgets by their fractions and draws a group once, filled with the member it shows', () => {
    const cell = { x: 0, y: 0, w: 100, h: 100 }
    const tiles = screenTiles(DESK, cell)
    expect(tiles.map((t) => [t.ref, t.title, t.group])).toEqual([
      ['a', 'Prices', false],
      ['b', 'News', false],
      ['t2', 'Tabs', true]
    ])
    expect(tiles[0]!.rect).toEqual({ x: 1.5, y: 1.5, w: 47, h: 97 })
    expect(tiles[2]!.rect).toEqual({ x: 51.5, y: 51.5, w: 47, h: 47 })
  })

  it('keeps a box that reaches past the frame (a scrolling screen) inside it', () => {
    const [tile] = screenTiles(screen([widget('far', 'Far', [0.9, 1.4, 0.5, 0.5])]), { x: 0, y: 0, w: 100, h: 100 })
    expect(tile!.rect.x + tile!.rect.w).toBeLessThanOrEqual(100)
    expect(tile!.rect.y + tile!.rect.h).toBeLessThanOrEqual(100)
  })

  it("falls back to a group's first member when none is marked as shown", () => {
    const [tile] = screenTiles(screen([], [group('g', 'G', [0, 0, 1, 1], ['m1', 'm2'])]), { x: 0, y: 0, w: 10, h: 10 })
    expect(tile!.ref).toBe('m1')
  })
})

// ---- a recording canvas (happy-dom has no rasterizer) ------------------------

class FakeImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  naturalWidth = 200
  naturalHeight = 100
  private _src = ''
  get src() { return this._src }
  set src(value: string) {
    this._src = value
    queueMicrotask(() => this.onload?.())
  }
}

interface Recorded {
  images: string[]
  texts: string[]
  dashed: number
}

const proto = HTMLCanvasElement.prototype as unknown as { getContext: unknown; toDataURL: unknown }
const original = { getContext: proto.getContext, toDataURL: proto.toDataURL }
let recorded: Recorded
let hasContext: boolean

beforeEach(() => {
  recorded = { images: [], texts: [], dashed: 0 }
  hasContext = true
  vi.stubGlobal('Image', FakeImage)
  proto.getContext = function () {
    if (!hasContext) return null
    const noop = () => {}
    return {
      save: noop, restore: noop, beginPath: noop, roundRect: noop, rect: noop, clip: noop, stroke: noop, fillRect: noop,
      drawImage: (img: FakeImage) => { recorded.images.push(img.src) },
      fillText: (text: string) => { recorded.texts.push(text) },
      setLineDash: (dash: number[]) => { if (dash.length) recorded.dashed++ },
      set fillStyle(_v: string) {}, set strokeStyle(_v: string) {}, set lineWidth(_v: number) {},
      set font(_v: string) {}, set textBaseline(_v: string) {}
    }
  }
  proto.toDataURL = () => DRAWN
})

afterEach(() => {
  proto.getContext = original.getContext
  proto.toDataURL = original.toDataURL
  vi.unstubAllGlobals()
})

describe('composeLayoutPicture', () => {
  it("draws each widget's preview in its box and names the boxes that have none", async () => {
    const pictureOf = vi.fn(async (ref: string) => ({ a: PREVIEW_A, t2: PREVIEW_TAB } as Record<string, string>)[ref] ?? null)
    expect(await composeLayoutPicture([DESK], pictureOf)).toBe(DRAWN)

    expect(recorded.images.sort()).toEqual([PREVIEW_A, PREVIEW_TAB].sort())
    expect(recorded.texts).toEqual(['News'])
    expect(recorded.dashed).toBe(1)
    // One read per box, never one per member of a group.
    expect(pictureOf.mock.calls.map(([ref]) => ref).sort()).toEqual(['a', 'b', 't2'])
  })

  it('draws nothing for screens with no boxes, or with no canvas to draw on', async () => {
    expect(await composeLayoutPicture([screen([])], async () => PREVIEW_A)).toBeNull()
    expect(await composeLayoutPicture([], async () => PREVIEW_A)).toBeNull()
    hasContext = false
    expect(await composeLayoutPicture([DESK], async () => PREVIEW_A)).toBeNull()
  })

  it('keeps drawing when a preview cannot be read', async () => {
    const pictureOf = async (ref: string) => {
      if (ref === 'a') throw new Error('store closed')
      return null
    }
    expect(await composeLayoutPicture([DESK], pictureOf)).toBe(DRAWN)
    expect(recorded.texts.sort()).toEqual(['News', 'Prices', 'Tabs'])
  })
})

describe('screensPicture', () => {
  it('is pending until drawn, then shows and settles on the drawing, with nothing to retake', async () => {
    const picture = screensPicture([DESK], async () => PREVIEW_A)
    expect(picture.src.value).toBeNull()
    expect(picture.pending.value).toBe(true)
    expect(picture.canRetake).toBe(false)
    expect(picture.version).toBeNull()

    expect(await picture.settled()).toBe(DRAWN)
    expect(picture.src.value).toBe(DRAWN)
    expect(picture.pending.value).toBe(false)
  })
})
