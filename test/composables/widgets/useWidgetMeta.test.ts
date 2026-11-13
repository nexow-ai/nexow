// Discovery metadata for widgets (description / category / tags). It is lazily
// AI-completed and then persisted on the widget record, so this file protects the
// three things that make it safe to call from anywhere in the app:
//   - CACHING: an existing meta short-circuits without a model call; `force` is the
//     only way past it (the post-codegen refresh).
//   - SINGLE-FLIGHT: the composer and the post-codegen hook both ask at roughly the
//     same time, and must share one generation rather than billing two — and the
//     slot has to free again afterwards or the widget is stuck on stale meta forever.
//   - THE QUIET FALLBACK: offline, or a BYOK-only deployment with no platform key,
//     must not break the publish flow — a heuristic (title + scanned venues) is
//     persisted instead, and any pre-existing meta wins over the heuristic.
// It also pins what is actually sent: the ACTIVE version's code and prompt, sliced.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useWidgetMeta } from '~/composables/widgets/useWidgetMeta'
import { setWidgetMeta } from '~/widgets/db'
import type { WidgetMeta } from '~/widgets/db'

interface FakeVersion { id: string; code: string; prompt: string }
interface FakeRecord {
  widgetId: string
  versions: FakeVersion[]
  activeVersionId: string | null
  meta?: WidgetMeta
}

const dbState = vi.hoisted(() => ({
  records: new Map<string, {
    widgetId: string
    versions: { id: string; code: string; prompt: string }[]
    activeVersionId: string | null
    meta?: { description: string; category: string; tags: string[] }
  }>()
}))

vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(async (id: string) => dbState.records.get(id)),
  setWidgetMeta: vi.fn(async (id: string, meta: { description: string; category: string; tags: string[] }) => {
    const rec = dbState.records.get(id)
    if (rec) rec.meta = meta
  })
}))

interface MetaBody { title: string; prompt: string; code: string }

const GENERATED: WidgetMeta = { description: 'Live BTC depth chart', category: 'markets', tags: ['binance', 'chart'] }

function makeFetchMock(impl: (url: string, opts: { method: string; body: MetaBody }) => Promise<{ meta: WidgetMeta }>) {
  return vi.fn(impl)
}

let fetchMock = makeFetchMock(async () => ({ meta: GENERATED }))

function put(record: FakeRecord) {
  dbState.records.set(record.widgetId, record)
}

describe('useWidgetMeta', () => {
  beforeEach(() => {
    dbState.records.clear()
    vi.clearAllMocks()
    fetchMock = makeFetchMock(async () => ({ meta: GENERATED }))
    vi.stubGlobal('$fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns null for a widget with no record and for one with no versions', async () => {
    const { ensureWidgetMeta } = useWidgetMeta()
    expect(await ensureWidgetMeta('ghost', 'Ghost')).toBeNull()

    put({ widgetId: 'blank', versions: [], activeVersionId: null })
    expect(await ensureWidgetMeta('blank', 'Blank')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(setWidgetMeta).not.toHaveBeenCalled()
  })

  it('generates from the ACTIVE version, persists it, and never asks again', async () => {
    put({
      widgetId: 'w1',
      versions: [
        { id: 'v1', code: 'OLD CODE', prompt: 'old prompt' },
        { id: 'v2', code: 'ACTIVE CODE', prompt: 'active prompt' }
      ],
      activeVersionId: 'v1'
    })

    const { ensureWidgetMeta } = useWidgetMeta()
    expect(await ensureWidgetMeta('w1', 'Depth')).toEqual(GENERATED)

    const [url, opts] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/widgets/meta')
    expect(opts.method).toBe('POST')
    expect(opts.body).toEqual({ title: 'Depth', prompt: 'old prompt', code: 'OLD CODE', widgetId: 'w1' })
    expect(setWidgetMeta).toHaveBeenCalledWith('w1', GENERATED)

    // Persisted on the record → the next caller is served from cache.
    expect(await ensureWidgetMeta('w1', 'Depth')).toEqual(GENERATED)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('falls back to the newest version when no active id resolves', async () => {
    put({
      widgetId: 'w-dangling',
      versions: [
        { id: 'v1', code: 'FIRST', prompt: 'p1' },
        { id: 'v2', code: 'NEWEST', prompt: 'p2' }
      ],
      activeVersionId: 'gone'
    })

    await useWidgetMeta().ensureWidgetMeta('w-dangling', 'Tail')

    expect(fetchMock.mock.calls[0]![1].body.code).toBe('NEWEST')
    // The prompt is read from the active version only, so a dangling pointer
    // sends an empty prompt rather than the wrong version's.
    expect(fetchMock.mock.calls[0]![1].body.prompt).toBe('')
  })

  it('caps the code and prompt it uploads', async () => {
    put({
      widgetId: 'w-big',
      versions: [{ id: 'v1', code: 'c'.repeat(20_000), prompt: 'p'.repeat(9000) }],
      activeVersionId: 'v1'
    })

    await useWidgetMeta().ensureWidgetMeta('w-big', 'Big')

    const body = fetchMock.mock.calls[0]![1].body
    expect(body.code).toHaveLength(16_000)
    expect(body.prompt).toHaveLength(4000)
  })

  it('force regenerates over an existing meta (the post-codegen refresh)', async () => {
    const stale: WidgetMeta = { description: 'stale', category: 'other', tags: [] }
    put({ widgetId: 'w-force', versions: [{ id: 'v1', code: 'C', prompt: 'p' }], activeVersionId: 'v1', meta: stale })

    const { ensureWidgetMeta } = useWidgetMeta()
    expect(await ensureWidgetMeta('w-force', 'T')).toEqual(stale)
    expect(fetchMock).not.toHaveBeenCalled()

    expect(await ensureWidgetMeta('w-force', 'T', { force: true })).toEqual(GENERATED)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(setWidgetMeta).toHaveBeenCalledWith('w-force', GENERATED)
  })

  it('shares ONE generation between simultaneous callers, and frees the slot afterwards', async () => {
    put({ widgetId: 'w-race', versions: [{ id: 'v1', code: 'C', prompt: 'p' }], activeVersionId: 'v1' })

    let release: (() => void) | null = null
    const gate = new Promise<void>((resolve) => { release = resolve })
    fetchMock = makeFetchMock(async () => { await gate; return { meta: GENERATED } })
    vi.stubGlobal('$fetch', fetchMock)

    const { ensureWidgetMeta } = useWidgetMeta()
    const a = ensureWidgetMeta('w-race', 'T')
    const b = ensureWidgetMeta('w-race', 'T')
    // Let both reach the in-flight check before the request resolves.
    await Promise.resolve()
    await Promise.resolve()
    release!()

    expect(await a).toEqual(GENERATED)
    expect(await b).toEqual(GENERATED)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(setWidgetMeta).toHaveBeenCalledTimes(1)

    // The map entry was released, so a later forced refresh is not swallowed.
    expect(await ensureWidgetMeta('w-race', 'T', { force: true })).toEqual(GENERATED)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('falls back to a heuristic when the platform call fails, and still persists it', async () => {
    // Offline / no platform key: publication review lets the author fix it up, but
    // the flow must not stop here.
    fetchMock = makeFetchMock(async () => { throw new Error('offline') })
    vi.stubGlobal('$fetch', fetchMock)

    const code = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
      .map((v) => `ctx.data.history({ provider: '${v}' })`)
      .join('\n')
    put({ widgetId: 'w-offline', versions: [{ id: 'v1', code, prompt: 'p' }], activeVersionId: 'v1' })

    const meta = await useWidgetMeta().ensureWidgetMeta('w-offline', 'Fallback title')

    expect(meta).toEqual({
      description: 'Fallback title',
      category: 'other',
      // Detected venues become the tags, capped at six.
      tags: ['a', 'b', 'c', 'd', 'e', 'f']
    })
    expect(setWidgetMeta).toHaveBeenCalledWith('w-offline', meta)
  })

  it('a failed refresh keeps the meta the widget already had rather than downgrading it', async () => {
    const curated: WidgetMeta = { description: 'Hand-written summary', category: 'markets', tags: ['btc'] }
    put({ widgetId: 'w-keep', versions: [{ id: 'v1', code: 'C', prompt: 'p' }], activeVersionId: 'v1', meta: curated })
    fetchMock = makeFetchMock(async () => { throw new Error('502') })
    vi.stubGlobal('$fetch', fetchMock)

    const meta = await useWidgetMeta().ensureWidgetMeta('w-keep', 'Other title', { force: true })

    expect(meta).toEqual(curated)
    expect(setWidgetMeta).toHaveBeenCalledWith('w-keep', curated)
  })

  it('an unscannable body still yields a heuristic with no tags', async () => {
    fetchMock = makeFetchMock(async () => { throw new Error('offline') })
    vi.stubGlobal('$fetch', fetchMock)
    put({ widgetId: 'w-plain', versions: [{ id: 'v1', code: 'export function render() {}', prompt: '' }], activeVersionId: 'v1' })

    expect(await useWidgetMeta().ensureWidgetMeta('w-plain', 'Plain')).toEqual({
      description: 'Plain',
      category: 'other',
      tags: []
    })
  })
  // A head's NAME also lives in meta (`meta.title`: a rename from the mobile app, the
  // server's auto-title, an accepted private share). It is not discovery metadata, so it
  // must neither stop the description from being generated nor be dropped when the
  // generated meta replaces the object.
  it('a meta holding only a name is still completed, and the name survives the write', async () => {
    put({
      widgetId: 'named',
      versions: [{ id: 'v1', code: 'export function render(){}', prompt: 'prix eur usd' }],
      activeVersionId: 'v1',
      meta: { title: 'Prix EUR/USD en direct' } as unknown as WidgetMeta
    })
    const { ensureWidgetMeta } = useWidgetMeta()
    expect(await ensureWidgetMeta('named', 'Prix EUR/USD en direct')).toEqual(GENERATED)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(setWidgetMeta).toHaveBeenCalledWith('named', { ...GENERATED, title: 'Prix EUR/USD en direct' })
  })

  it('a forced refresh keeps the name too', async () => {
    put({
      widgetId: 'named2',
      versions: [{ id: 'v1', code: 'export function render(){}', prompt: 'p' }],
      activeVersionId: 'v1',
      meta: { description: 'old', category: 'other', tags: [], title: 'My board' } as unknown as WidgetMeta
    })
    const { ensureWidgetMeta } = useWidgetMeta()
    await ensureWidgetMeta('named2', 'My board', { force: true })
    expect(setWidgetMeta).toHaveBeenCalledWith('named2', { ...GENERATED, title: 'My board' })
  })

  // The category the AUTHOR picked at publish time is theirs: the refresh after the next
  // code change must not swap it for the model's guess. (The storage drivers keep it on
  // the record through withKeptTitle; ensureWidgetMeta reports what was kept.)
  it('a forced refresh keeps a category the author picked', async () => {
    put({
      widgetId: 'picked',
      versions: [{ id: 'v1', code: 'C', prompt: 'p' }],
      activeVersionId: 'v1',
      meta: { description: 'old', category: 'fun', tags: [], categoryByAuthor: true }
    })
    const { ensureWidgetMeta } = useWidgetMeta()
    expect(await ensureWidgetMeta('picked', 'T', { force: true }))
      .toEqual({ ...GENERATED, category: 'fun', categoryByAuthor: true })
  })

  it('records the author\'s category on the widget, keeping its other details', async () => {
    put({
      widgetId: 'choose',
      versions: [{ id: 'v1', code: 'C', prompt: 'p' }],
      activeVersionId: 'v1',
      meta: { description: 'Depth', category: 'markets', tags: ['btc'] }
    })
    const { setAuthorCategory } = useWidgetMeta()
    await setAuthorCategory('choose', 'trading')
    expect(setWidgetMeta).toHaveBeenCalledWith('choose', {
      description: 'Depth', category: 'trading', tags: ['btc'], categoryByAuthor: true
    })
    // The same pick again writes nothing.
    vi.mocked(setWidgetMeta).mockClear()
    await setAuthorCategory('choose', 'trading')
    expect(setWidgetMeta).not.toHaveBeenCalled()
  })
})
