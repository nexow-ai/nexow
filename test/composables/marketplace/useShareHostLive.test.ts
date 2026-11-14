// Sharing a screen off its tab, or a workspace off the rail, ships the picture the dialog
// showed (0213): the screen's own background shot, or its workspace's screens' shots as one
// mosaic, falling back to the drawing when nothing was ever shot. A payload with no picture
// carries no `thumbnail` key at all.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { shareHostState, useShareHost } from '~/composables/marketplace/useShareHost'

const SHOT = 'data:image/jpeg;base64,c2hvdA=='
const DRAWN = 'data:image/jpeg;base64,ZHJhd24='

const h = vi.hoisted(() => ({
  pictures: {} as Record<string, string>,
  mosaicCells: null as unknown,
  drawnScreens: null as unknown,
  screen: { title: 'Desk', widgets: [{ ref: 'w1', title: 'A', fx: 0, fy: 0, fw: 1, fh: 1, code: 'x' }], groups: [], links: [] }
}))

vi.mock('~/composables/library/useScreenPictures', () => ({
  useScreenPictures: () => ({ pictureForScreen: (id: string) => h.pictures[id] })
}))
vi.mock('~/marketplace/layoutPicture', async () => {
  const { markRaw, ref: r } = await import('vue')
  const drawn = (value: string | null) =>
    markRaw({ src: r(value), pending: r(false), version: null, canRetake: false, retake: () => {}, settled: async () => value })
  return {
    fitListingPicture: vi.fn(async (value: string | null | undefined) => value ?? null),
    screensPicture: vi.fn((screens: unknown) => { h.drawnScreens = screens; return drawn(DRAWN) }),
    mosaicPicture: vi.fn((cells: { picture: string | null }[]) => {
      h.mosaicCells = cells
      return drawn(cells.some((c) => c.picture) ? SHOT : null)
    })
  }
})
vi.mock('~/composables/widgets/useVersionThumbUrl', () => ({ useVersionThumbUrl: () => () => null }))

mockNuxtImport('useI18n', () => () => ({ t: (key: string) => key }))
mockNuxtImport('useShareDialog', () => () => ({ requireAccount: () => true, originIsMine: () => false }))
mockNuxtImport('useWidgetLibrary', () => () => ({ saveWidgetToLibrary: vi.fn() }))
mockNuxtImport('useScreenLibrary', () => () => ({
  saveScreen: vi.fn(async () => ({ id: 'e1', title: 'Desk', screen: h.screen })),
  stampScreenOrigin: vi.fn(async () => {})
}))
mockNuxtImport('useWorkspaceLibrary', () => () => ({
  saveWorkspace: vi.fn(async () => ({ id: 'w1', title: 'Ops', screens: [h.screen, h.screen] })),
  stampWorkspaceOrigin: vi.fn(async () => {})
}))
mockNuxtImport('useWidgetThumbnails', () => () => ({
  captureThumbnailFor: vi.fn(),
  thumbnailFor: () => undefined,
  replaceVersionThumb: vi.fn()
}))
mockNuxtImport('useAuth', () => () => ({ userId: ref(null) }))
mockNuxtImport('useWidgetMeta', () => () => ({ ensureWidgetMeta: vi.fn(), setAuthorCategory: vi.fn() }))

const dashboard = (id: string, name: string, widgets = 1) =>
  ({ id, name, widgets: Array.from({ length: widgets }, (_, i) => ({ id: `${id}-${i}`, title: 'A', fx: 0, fy: 0, fw: 1, fh: 1 })), groups: [] })

async function built() {
  const request = shareHostState().request.value as unknown as { build: (scope: unknown) => Promise<{ payload: Record<string, unknown> }> }
  return (await request.build({})).payload
}

beforeEach(() => {
  h.pictures = {}
  h.mosaicCells = null
  h.drawnScreens = null
  shareHostState().request.value = null
})

describe('sharing a live screen', () => {
  it('opens on the screen\'s own shot and ships it', async () => {
    h.pictures = { d1: SHOT }
    await useShareHost().shareLiveScreen(dashboard('d1', 'Desk') as never)

    expect(h.drawnScreens).toBeNull()
    expect(await built()).toMatchObject({ kind: 'screen', title: 'Desk', thumbnail: SHOT })
  })

  it('falls back to the drawing for a screen never shot', async () => {
    await useShareHost().shareLiveScreen(dashboard('d1', 'Desk') as never)

    expect(h.drawnScreens).toEqual([h.screen])
    expect(await built()).toMatchObject({ thumbnail: DRAWN })
  })
})

describe('sharing a live workspace', () => {
  it('ships its screens\' shots as one mosaic, skipping empty screens', async () => {
    h.pictures = { d1: SHOT }
    const workspace = { id: 'ws', name: 'Ops', dashboards: [dashboard('d1', 'One'), dashboard('d2', 'Two'), dashboard('d3', 'Blank', 0)] }
    await useShareHost().shareLiveWorkspace(workspace as never)

    expect(h.mosaicCells).toEqual([{ picture: SHOT, title: 'One' }, { picture: null, title: 'Two' }])
    const payload = await built()
    expect(payload).toMatchObject({ kind: 'workspace', title: 'Ops', thumbnail: SHOT })
    expect(payload.screens).toHaveLength(2)
  })

  it('ships no thumbnail key when there is no picture at all', async () => {
    const workspace = { id: 'ws', name: 'Ops', dashboards: [dashboard('d1', 'One')] }
    await useShareHost().shareLiveWorkspace(workspace as never)

    expect('thumbnail' in (await built())).toBe(false)
  })
})
