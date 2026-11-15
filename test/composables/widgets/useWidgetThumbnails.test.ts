// Widget previews: the automatic capture that fills the library cards and the
// on-canvas rows. What this file protects:
//   - the FREEZE GUARD. The comments call it out twice: a full-DPR capture of a big
//     widget builds a canvas large enough to lock the tab, so the requested
//     pixelRatio must always land inside [0.2, 0.5] and the stored image must be
//     downscaled to a 480px long edge. Both are asserted on real numbers.
//   - the wait-then-settle state machine: a code change rebuilds the iframe, so the
//     capture waits for the runtime to re-register, retries once, and treats a
//     missing preview as non-fatal (null, never a throw).
//   - propagation by ACTIVE CODE: a deployed copy's render fills the library entry it
//     came from — but a curated entry that already has a preview is never repainted.
//   - the persist/re-read mirror (IndexedDB ↔ the reactive map) and the "fresh"
//     pulse, whose stamp guard stops an older timer clearing a newer mark.
// The IndexedDB layer and the library are faked; useWidgetCapture is the REAL
// registry, driven by fake runtimes.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { useWidgetCapture, type WidgetCaptureResult } from '~/composables/widgets/useWidgetCapture'
import { saveThumbnail, deleteThumbnail, copyThumbnail } from '~/widgets/db'

interface FakeVersion { id: string; code: string }
interface FakeRecord { widgetId: string; versions: FakeVersion[]; activeVersionId: string | null }

const dbState = vi.hoisted(() => ({
  thumbs: new Map<string, string>(),
  icons: {} as Record<string, string>,
  records: new Map<string, { widgetId: string; versions: { id: string; code: string }[]; activeVersionId: string | null }>()
}))

vi.mock('~/widgets/db', () => ({
  getAllThumbnails: vi.fn(async () =>
    [...dbState.thumbs].map(([id, dataUrl]) => ({ id, dataUrl, updatedAt: 1 }))
  ),
  getAllWidgetIcons: vi.fn(async () => ({ ...dbState.icons })),
  getAllPendingIcons: vi.fn(async () => ({})),
  saveThumbnail: vi.fn(async (id: string, dataUrl: string) => { dbState.thumbs.set(id, dataUrl) }),
  getThumbnail: vi.fn(async (id: string) =>
    dbState.thumbs.has(id) ? { id, dataUrl: dbState.thumbs.get(id)!, updatedAt: 1 } : undefined
  ),
  copyThumbnail: vi.fn(async (fromId: string, toId: string) => {
    const v = dbState.thumbs.get(fromId)
    if (v !== undefined) dbState.thumbs.set(toId, v)
  }),
  deleteThumbnail: vi.fn(async (id: string) => { dbState.thumbs.delete(id) }),
  getWidgetRecord: vi.fn(async (id: string) => dbState.records.get(id))
}))

type LibRow = { id: string; versions: { id: string; code: string }[]; activeVersionId: string | null }

const libState = vi.hoisted(() => ({
  /** What loadLibrary() hydrates in — proves the lazy load actually happened. */
  persisted: [] as { id: string; versions: { id: string; code: string }[]; activeVersionId: string | null }[],
  loadCalls: 0,
  setEntries: (_rows: { id: string; versions: { id: string; code: string }[]; activeVersionId: string | null }[]) => {}
}))

vi.mock('~/composables/library/useWidgetLibrary', async () => {
  const { shallowRef } = await import('vue')
  const library = shallowRef<{ id: string; versions: { id: string; code: string }[]; activeVersionId: string | null }[]>([])
  libState.setEntries = (rows) => { library.value = rows }
  return {
    useWidgetLibrary: () => ({
      library,
      loadLibrary: async () => {
        libState.loadCalls++
        library.value = [...libState.persisted]
      }
    })
  }
})

// ---- fake raster layer (happy-dom has no rasterizer) ------------------------

class FakeImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  width = 0
  height = 0
  private _src = ''
  get src(): string { return this._src }
  set src(value: string) {
    this._src = value
    queueMicrotask(() => {
      if (value.includes('undecodable')) { this.onerror?.(); return }
      const m = /#(\d+)x(\d+)/.exec(value)
      this.width = m ? Number(m[1]) : 100
      this.height = m ? Number(m[2]) : 100
      this.onload?.()
    })
  }
}

const canvasProto = HTMLCanvasElement.prototype as unknown as { getContext: unknown; toDataURL: unknown }
canvasProto.getContext = function (this: HTMLCanvasElement) {
  return { canvas: this, drawImage() {} }
}
// Encodes the OUTPUT size so a test can read the downscale result off the string.
canvasProto.toDataURL = function (this: HTMLCanvasElement, type?: string, quality?: number) {
  return `data:${type};q=${quality};thumb-${this.width}x${this.height}`
}
vi.stubGlobal('Image', FakeImage)

// ---- fake runtimes ----------------------------------------------------------

interface Runtime {
  calls: ({ backgroundColor?: string; pixelRatio?: number } | undefined)[]
}

const registered: string[] = []

function registerRuntime(
  id: string,
  opts: { dataUrl?: string; size?: { width: number; height: number } | null; failTimes?: number } = {}
): Runtime {
  const calls: Runtime['calls'] = []
  let failures = opts.failTimes ?? 0
  const iframe = opts.size === null ? null : document.createElement('iframe')
  if (iframe && opts.size) {
    const r = { x: 0, y: 0, left: 0, top: 0, width: opts.size.width, height: opts.size.height, right: opts.size.width, bottom: opts.size.height, toJSON: () => ({}) }
    iframe.getBoundingClientRect = () => r as DOMRect
  }
  useWidgetCapture().register(id, {
    iframe: () => iframe,
    capture: async (o): Promise<WidgetCaptureResult> => {
      calls.push(o)
      if (failures > 0) { failures--; throw new Error('contentWindow not ready') }
      return { dataUrl: opts.dataUrl ?? 'data:image/png;base64,shot#1000x400', width: 1000, height: 400 }
    }
  })
  registered.push(id)
  return { calls }
}

const rec = (widgetId: string, versions: FakeVersion[], activeVersionId: string | null): FakeRecord =>
  ({ widgetId, versions, activeVersionId })

describe('useWidgetThumbnails', () => {
  beforeEach(() => {
    dbState.thumbs.clear()
    dbState.icons = {}
    dbState.records.clear()
    libState.setEntries([])
    libState.persisted = []
    libState.loadCalls = 0
    vi.clearAllMocks()
    useWidgetThumbnails().thumbnails.value = {}
  })

  afterEach(() => {
    const { unregister } = useWidgetCapture()
    for (const id of registered.splice(0)) unregister(id)
  })

  it('shows a chosen icon before the captured preview, without making it one', async () => {
    dbState.thumbs.set('a', 'data:image/jpeg;a')
    dbState.thumbs.set('b', 'data:image/jpeg;b')
    dbState.icons = { a: 'https://x.supabase.co/storage/v1/object/public/profile-posts/u/widget-icons/a-1.jpg' }

    const { loadThumbnails, thumbnailFor, iconFor, pictureFor } = useWidgetThumbnails()
    await loadThumbnails()

    expect(pictureFor('a')).toBe(dbState.icons.a)
    expect(iconFor('a')).toBe(dbState.icons.a)
    // The capture pipeline asks thumbnailFor whether a preview exists yet; an icon is
    // not one, so it must not answer for it.
    expect(thumbnailFor('a')).toBe('data:image/jpeg;a')
    expect(pictureFor('b')).toBe('data:image/jpeg;b')
    expect(pictureFor('missing')).toBeUndefined()
  })

  it('loadThumbnails mirrors the persisted previews into reactive state', async () => {
    dbState.thumbs.set('a', 'data:image/jpeg;a')
    dbState.thumbs.set('b', 'data:image/jpeg;b')

    const { loadThumbnails, thumbnailFor, thumbnails } = useWidgetThumbnails()
    await loadThumbnails()

    expect(thumbnailFor('a')).toBe('data:image/jpeg;a')
    expect(thumbnailFor('b')).toBe('data:image/jpeg;b')
    expect(thumbnailFor('missing')).toBeUndefined()
    expect(Object.keys(thumbnails.value).sort()).toEqual(['a', 'b'])
  })

  it('setThumbnail persists and mirrors in one step', async () => {
    const { setThumbnail, thumbnailFor } = useWidgetThumbnails()
    await setThumbnail('w-set', 'data:image/jpeg;set')

    expect(saveThumbnail).toHaveBeenCalledWith('w-set', 'data:image/jpeg;set')
    expect(dbState.thumbs.get('w-set')).toBe('data:image/jpeg;set')
    expect(thumbnailFor('w-set')).toBe('data:image/jpeg;set')
  })

  it('the fresh pulse expires on its own, and a re-capture is not cleared by the older timer', async () => {
    vi.useFakeTimers()
    try {
      const { setThumbnail, isFresh } = useWidgetThumbnails()
      await setThumbnail('w-pulse', 'v1')
      expect(isFresh('w-pulse')).toBe(true)

      // Re-captured 2s in: the first mark's timer is still pending and must NOT
      // clear the newer stamp when it fires.
      vi.advanceTimersByTime(2000)
      await setThumbnail('w-pulse', 'v2')
      vi.advanceTimersByTime(600)
      expect(isFresh('w-pulse')).toBe(true)

      vi.advanceTimersByTime(2000)
      expect(isFresh('w-pulse')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('copyThumbnailTo re-reads the copy so the destination id mirrors it too', async () => {
    dbState.thumbs.set('src', 'data:image/jpeg;src')
    const { copyThumbnailTo, thumbnailFor, isFresh } = useWidgetThumbnails()

    await copyThumbnailTo('src', 'dest')

    expect(copyThumbnail).toHaveBeenCalledWith('src', 'dest')
    expect(thumbnailFor('dest')).toBe('data:image/jpeg;src')
    expect(isFresh('dest')).toBe(true)
  })

  it('copyThumbnailTo writes nothing when the source had no preview', async () => {
    const { copyThumbnailTo, thumbnailFor } = useWidgetThumbnails()
    await copyThumbnailTo('no-such-src', 'dest2')
    expect(thumbnailFor('dest2')).toBeUndefined()
  })

  it('removeThumbnail drops it from storage and from the map', async () => {
    dbState.thumbs.set('w-rm', 'data:image/jpeg;rm')
    const { loadThumbnails, removeThumbnail, thumbnailFor } = useWidgetThumbnails()
    await loadThumbnails()
    expect(thumbnailFor('w-rm')).toBeTruthy()

    await removeThumbnail('w-rm')

    expect(deleteThumbnail).toHaveBeenCalledWith('w-rm')
    expect(dbState.thumbs.has('w-rm')).toBe(false)
    expect(thumbnailFor('w-rm')).toBeUndefined()
  })

  it('propagateThumbnail fills same-code library entries and never repaints a curated one', async () => {
    dbState.thumbs.set('w-live', 'data:image/jpeg;live')
    dbState.thumbs.set('curated', 'data:image/jpeg;curated')
    dbState.records.set('w-live', rec('w-live', [{ id: 'v1', code: 'CODE-A' }], 'v1'))
    libState.setEntries([
      { id: 'twin', versions: [{ id: 'x', code: 'CODE-A' }], activeVersionId: 'x' },
      { id: 'curated', versions: [{ id: 'y', code: 'CODE-A' }], activeVersionId: 'y' },
      { id: 'different', versions: [{ id: 'z', code: 'CODE-B' }], activeVersionId: 'z' }
    ] satisfies LibRow[])

    const { loadThumbnails, propagateThumbnail, thumbnailFor } = useWidgetThumbnails()
    await loadThumbnails()
    await propagateThumbnail('w-live')

    // The deployed copy's render fills the entry it was deployed from…
    expect(thumbnailFor('twin')).toBe('data:image/jpeg;live')
    // …but a variant's render must not repaint a card that already has one…
    expect(thumbnailFor('curated')).toBe('data:image/jpeg;curated')
    // …and unrelated code is left alone.
    expect(thumbnailFor('different')).toBeUndefined()
    expect(libState.loadCalls).toBe(0) // the library was already in memory
  })

  it('propagateThumbnail loads the library on demand and matches on the ACTIVE version', async () => {
    dbState.thumbs.set('w-active', 'data:image/jpeg;active')
    // The active version is the FIRST one, not the newest — the dedup key must
    // follow activeVersionId rather than "last wins".
    dbState.records.set('w-active', rec('w-active', [
      { id: 'v1', code: 'ACTIVE' },
      { id: 'v2', code: 'NEWER' }
    ], 'v1'))
    libState.persisted = [
      { id: 'match', versions: [{ id: 'a', code: 'ACTIVE' }], activeVersionId: 'a' },
      { id: 'newer', versions: [{ id: 'b', code: 'NEWER' }], activeVersionId: 'b' }
    ]

    const { propagateThumbnail, thumbnailFor } = useWidgetThumbnails()
    await propagateThumbnail('w-active')

    expect(libState.loadCalls).toBe(1)
    expect(thumbnailFor('match')).toBe('data:image/jpeg;active')
    expect(thumbnailFor('newer')).toBeUndefined()
  })

  it('propagateThumbnail falls back to the newest version when no active id resolves', async () => {
    dbState.thumbs.set('w-dangling', 'data:image/jpeg;dangling')
    dbState.records.set('w-dangling', rec('w-dangling', [
      { id: 'v1', code: 'OLD' },
      { id: 'v2', code: 'LATEST' }
    ], null))
    libState.setEntries([{ id: 'tail', versions: [{ id: 'q', code: 'LATEST' }], activeVersionId: 'gone' }])

    const { propagateThumbnail, thumbnailFor } = useWidgetThumbnails()
    await propagateThumbnail('w-dangling')

    expect(thumbnailFor('tail')).toBe('data:image/jpeg;dangling')
  })

  it('propagateThumbnail is a quiet no-op without a preview or without code', async () => {
    const { propagateThumbnail, thumbnailFor } = useWidgetThumbnails()
    libState.setEntries([{ id: 'untouched', versions: [{ id: 'v', code: 'C' }], activeVersionId: 'v' }])

    // No preview at all.
    await propagateThumbnail('w-none')
    // A preview, but no record → no content key to match on.
    dbState.thumbs.set('w-orphan', 'data:image/jpeg;orphan')
    await propagateThumbnail('w-orphan')
    // A record with no versions.
    dbState.thumbs.set('w-empty', 'data:image/jpeg;empty')
    dbState.records.set('w-empty', rec('w-empty', [], null))
    await propagateThumbnail('w-empty')

    expect(thumbnailFor('untouched')).toBeUndefined()
    expect(saveThumbnail).not.toHaveBeenCalled()
  })

  it('captureThumbnailFor gives up quietly when the runtime never becomes capturable', async () => {
    const { captureThumbnailFor, thumbnailFor } = useWidgetThumbnails()
    const out = await captureThumbnailFor('w-never', { settleMs: 0, maxWaitMs: 120 })
    expect(out).toBeNull()
    expect(thumbnailFor('w-never')).toBeUndefined()
    expect(saveThumbnail).not.toHaveBeenCalled()
  })

  it('captureThumbnailFor waits for a rebuilding runtime, then stores a downscaled preview', async () => {
    const { captureThumbnailFor, thumbnailFor, isFresh } = useWidgetThumbnails()
    // The iframe is still rebuilding when the post-codegen hook fires.
    const late: { runtime: Runtime | null } = { runtime: null }
    setTimeout(() => { late.runtime = registerRuntime('w-late', { size: { width: 1200, height: 700 } }) }, 220)

    const stored = await captureThumbnailFor('w-late', { settleMs: 0, maxWaitMs: 4000 })

    // 1000x400 capture, 480px cap → 480x192 JPEG at the configured quality.
    expect(stored).toBe('data:image/jpeg;q=0.82;thumb-480x192')
    expect(thumbnailFor('w-late')).toBe(stored)
    expect(dbState.thumbs.get('w-late')).toBe(stored)
    expect(isFresh('w-late')).toBe(true)
    // 480 / 1200 = 0.4, inside the safe band — the raster stays small.
    expect(late.runtime!.calls[0]?.pixelRatio).toBeCloseTo(0.4)
  })

  it('the requested pixelRatio never leaves [0.2, 0.5], whatever the widget size', async () => {
    const { captureThumbnailFor } = useWidgetThumbnails()

    // A small widget would ask for 0.8 — capped, so a HiDPI capture cannot blow up.
    const small = registerRuntime('w-small', { size: { width: 600, height: 300 } })
    await captureThumbnailFor('w-small', { settleMs: 0 })
    expect(small.calls[0]?.pixelRatio).toBe(0.5)

    // A wall-sized widget would ask for 0.1 — floored, so it stays legible.
    const huge = registerRuntime('w-huge', { size: { width: 4800, height: 2000 } })
    await captureThumbnailFor('w-huge', { settleMs: 0 })
    expect(huge.calls[0]?.pixelRatio).toBe(0.2)

    // Registered but with no measurable iframe: assume the worst and go smallest.
    const unknown = registerRuntime('w-unsized', { size: null })
    await captureThumbnailFor('w-unsized', { settleMs: 0 })
    expect(unknown.calls[0]?.pixelRatio).toBe(0.2)
  })

  it('captureThumbnailFor retries once when the first capture hits a not-yet-ready sandbox', async () => {
    const { captureThumbnailFor, thumbnailFor } = useWidgetThumbnails()
    const runtime = registerRuntime('w-retry', { size: { width: 1000, height: 500 }, failTimes: 1 })

    const stored = await captureThumbnailFor('w-retry', { settleMs: 0 })

    expect(runtime.calls).toHaveLength(2)
    expect(stored).toBe('data:image/jpeg;q=0.82;thumb-480x192')
    expect(thumbnailFor('w-retry')).toBe(stored)
  })

  it('a preview that cannot be produced is non-fatal: null, nothing persisted', async () => {
    const { captureThumbnailFor, thumbnailFor } = useWidgetThumbnails()
    // A capture whose image decodes to nothing fails downscale on BOTH attempts.
    const runtime = registerRuntime('w-broken', { size: { width: 1000, height: 500 }, dataUrl: 'data:image/png;base64,x#0x0' })

    const stored = await captureThumbnailFor('w-broken', { settleMs: 0 })

    expect(stored).toBeNull()
    expect(runtime.calls).toHaveLength(2)
    expect(thumbnailFor('w-broken')).toBeUndefined()
    expect(saveThumbnail).not.toHaveBeenCalled()
  })

  it('a successful capture propagates to same-code library entries with no preview', async () => {
    dbState.records.set('w-prop', rec('w-prop', [{ id: 'v1', code: 'SHARED' }], 'v1'))
    libState.setEntries([{ id: 'entry-prop', versions: [{ id: 'e', code: 'SHARED' }], activeVersionId: 'e' }])
    const { captureThumbnailFor, thumbnailFor } = useWidgetThumbnails()
    registerRuntime('w-prop', { size: { width: 1000, height: 500 } })

    const stored = await captureThumbnailFor('w-prop', { settleMs: 0 })
    // propagateThumbnail is fired-and-forgotten inside the capture; let it settle.
    await vi.waitFor(() => expect(thumbnailFor('entry-prop')).toBe(stored))
  })
})
