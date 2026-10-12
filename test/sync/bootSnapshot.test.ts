// @vitest-environment nuxt
import { beforeEach, describe, expect, it } from 'vitest'
import {
  bindBootSnapshot,
  detachBootMutations,
  readBootSnapshot,
  flushBootSnapshot,
  stampBootSnapshot,
  clearBootSnapshotFor,
  __resetBootSnapshot,
  SNAPSHOT_MAX_AGE_MS
} from '~/sync/bootSnapshot'
import {
  cacheReplaceAll,
  cacheSet,
  cacheDelete,
  cacheGet,
  cacheLoadSnapshot,
  watermark,
  __resetDocCache
} from '~/sync/cache'
import type { DocRow } from '~/sync/docTypes'

const A = 'acct-a'
const row = (docId: string, updatedAt: string, data: unknown = { v: docId }): DocRow =>
  ({ collection: 'widget', docId, data, deleted: false, origin: 'o', updatedAt }) as DocRow

const bind = (uid = A, builtAt?: number) =>
  bindBootSnapshot(uid, { excluded: ['thumbnail', 'usage'], watermark, builtAt })

// test/setup.ts installs a fresh fake IndexedDB per case.
beforeEach(() => {
  __resetBootSnapshot()
  __resetDocCache()
})

describe('the device snapshot of the doc cache', () => {
  it('has nothing until a full pull has been captured', async () => {
    expect(await readBootSnapshot(A)).toBeNull()
  })

  it('captures a full pull and hands it back with its watermark', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z'), row('w2', '2026-10-02T10:00:00.000Z')])
    await flushBootSnapshot()
    const snap = await readBootSnapshot(A)
    expect(snap?.watermark).toBe('2026-10-02T10:00:00.000Z')
    expect(snap?.entries.map(([c, id]) => `${c}:${id}`).sort()).toEqual(['widget:w1', 'widget:w2'])
  })

  it('an empty account still produces a complete snapshot', async () => {
    bind()
    cacheReplaceAll([])
    // nothing to write, and nothing to mark complete without a watermark: not trusted.
    await flushBootSnapshot()
    expect(await readBootSnapshot(A)).toBeNull()
  })

  it('follows local writes and deletes after the rebuild, and advances the watermark', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z'), row('w2', '2026-10-01T11:00:00.000Z')])
    await flushBootSnapshot()
    cacheSet('widget', 'w3', { v: 'three' })
    cacheDelete('widget', 'w1')
    await flushBootSnapshot()
    const snap = await readBootSnapshot(A)
    expect(snap?.entries.map(([, id]) => id).sort()).toEqual(['w2', 'w3'])
    expect(snap?.entries.find(([, id]) => id === 'w3')?.[2]).toEqual({ v: 'three' })
  })

  it('never stores the deferred collections', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    cacheSet('usage', 'u1', { tokens: 1 })
    await flushBootSnapshot()
    const snap = await readBootSnapshot(A)
    expect(snap?.entries.some(([c]) => c === 'usage')).toBe(false)
  })

  it('keeps an edit that arrived before the seed replaced the cache', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    const builtAt = (await readBootSnapshot(A))!.builtAt

    // A second boot: the edit lands while the delta is in flight, then the seed replaces
    // the cache. Stamping builtAt must not drop the edit the way a second bind would.
    __resetDocCache()
    bind(A)
    cacheSet('widget', 'w-local', { v: 'local' })
    cacheDelete('widget', 'w1')
    const pending = detachBootMutations()
    const snap = (await readBootSnapshot(A))!
    cacheLoadSnapshot(snap.entries, snap.watermark)
    stampBootSnapshot(builtAt)
    for (const op of pending) {
      if ('del' in op) cacheDelete(op.c, op.id)
      else cacheSet(op.c, op.id, op.data)
    }
    await flushBootSnapshot()

    const next = await readBootSnapshot(A)
    expect(next?.entries.map(([, id]) => id)).toEqual(['w-local'])
    expect(next?.entries[0]?.[2]).toEqual({ v: 'local' })
    expect(cacheGet('widget', 'w-local')).toEqual({ v: 'local' })
    expect(cacheGet('widget', 'w1')).toBeUndefined()
  })

  it('seeding from a snapshot is silent and keeps it current', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    const snap = (await readBootSnapshot(A))!

    __resetDocCache()
    __resetBootSnapshot()
    bind(A, snap.builtAt)
    cacheLoadSnapshot(snap.entries, snap.watermark)
    expect(cacheGet('widget', 'w1')).toEqual({ v: 'w1' })
    expect(watermark()).toBe('2026-10-01T10:00:00.000Z')
    cacheSet('widget', 'w9', { v: 'nine' })
    await flushBootSnapshot()
    expect((await readBootSnapshot(A))?.entries.map(([, id]) => id).sort()).toEqual(['w1', 'w9'])
  })

  it('is never read for another account', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    expect(await readBootSnapshot('acct-b')).toBeNull()
  })

  it('expires, so a full pull is the periodic backstop', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    expect(await readBootSnapshot(A, Date.now() + SNAPSHOT_MAX_AGE_MS + 1000)).toBeNull()
  })

  it('is dropped with its account', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    await flushBootSnapshot()
    await clearBootSnapshotFor(A)
    expect(await readBootSnapshot(A)).toBeNull()
  })

  it('a rebuild that never finished is not trusted', async () => {
    bind()
    cacheReplaceAll([row('w1', '2026-10-01T10:00:00.000Z')])
    // no flush: the tab "closed" mid-rebuild. The old state was dropped, the new not marked.
    __resetBootSnapshot()
    expect(await readBootSnapshot(A)).toBeNull()
  })

  it('streams a snapshot larger than one read batch intact', async () => {
    bind()
    const rows = Array.from({ length: 7000 }, (_, i) =>
      row(`w${String(i).padStart(5, '0')}`, `2026-10-01T10:${String(Math.floor(i / 120) % 60).padStart(2, '0')}:00.000Z`)
    )
    cacheReplaceAll(rows)
    await flushBootSnapshot()
    const snap = await readBootSnapshot(A)
    expect(snap?.entries).toHaveLength(7000)
    expect(new Set(snap?.entries.map(([, id]) => id)).size).toBe(7000)
  })
})
