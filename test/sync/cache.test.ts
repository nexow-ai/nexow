// @vitest-environment node
// cache.ts — the in-memory working set of cloud mode. Rows apply live/tombstoned,
// and the updatedAt watermark (the realtime catch-up cursor) only ever advances.
import { describe, it, expect, afterEach } from 'vitest'
import type { DocRow } from '~/sync/docTypes'
import {
  cacheApplyRow,
  cacheReplaceAll,
  cacheGet,
  cacheGetAll,
  cacheHas,
  watermark,
  __resetDocCache
} from '~/sync/cache'

function row(over: Partial<DocRow>): DocRow {
  return {
    collection: 'widget',
    docId: 'w1',
    data: { rev: 1 },
    deleted: false,
    origin: null,
    updatedAt: '2026-07-14T10:00:00.000Z',
    ...over
  }
}

afterEach(() => {
  __resetDocCache()
})

describe('cacheApplyRow', () => {
  it('applies a live row and advances the watermark to its updatedAt', () => {
    cacheApplyRow(row({ data: { rev: 1 } }))

    expect(cacheGet('widget', 'w1')).toEqual({ rev: 1 })
    expect(cacheHas('widget', 'w1')).toBe(true)
    expect(watermark()).toBe('2026-07-14T10:00:00.000Z')
  })

  it('a tombstone deletes the doc and still advances the watermark', () => {
    cacheApplyRow(row({ data: { rev: 1 } }))
    cacheApplyRow(row({ data: null, deleted: true, updatedAt: '2026-07-14T10:05:00.000Z' }))

    expect(cacheHas('widget', 'w1')).toBe(false)
    expect(cacheGet('widget', 'w1')).toBeUndefined()
    expect(watermark()).toBe('2026-07-14T10:05:00.000Z')
  })

  it('an older row applies its data but never regresses the watermark', () => {
    cacheApplyRow(row({ updatedAt: '2026-07-14T10:05:00.000Z' }))
    cacheApplyRow(row({ docId: 'w2', data: { rev: 9 }, updatedAt: '2026-07-14T09:00:00.000Z' }))

    expect(cacheGet('widget', 'w2')).toEqual({ rev: 9 }) // data still lands
    expect(watermark()).toBe('2026-07-14T10:05:00.000Z') // cursor holds the max

    // a blank updatedAt (defensive) does not regress it either
    cacheApplyRow(row({ docId: 'w3', updatedAt: '' }))
    expect(watermark()).toBe('2026-07-14T10:05:00.000Z')
  })
})

describe('cacheReplaceAll', () => {
  it('replaces the working set and resets the watermark to the new rows', () => {
    cacheApplyRow(row({ docId: 'stale', updatedAt: '2026-07-14T12:00:00.000Z' }))
    expect(watermark()).toBe('2026-07-14T12:00:00.000Z')

    // account switch: hydration rows are all OLDER than the previous account's cursor
    cacheReplaceAll([
      row({ docId: 'a', data: { n: 1 }, updatedAt: '2026-07-14T08:00:00.000Z' }),
      row({ docId: 'b', data: { n: 2 }, updatedAt: '2026-07-14T08:30:00.000Z' }),
      row({ docId: 'gone', data: null, deleted: true, updatedAt: '2026-07-14T08:10:00.000Z' })
    ])

    expect(cacheHas('widget', 'stale')).toBe(false) // old account's docs are gone
    expect(cacheGetAll('widget')).toEqual([{ n: 1 }, { n: 2 }]) // tombstone excluded
    // the watermark was RESET, not merely advanced — it now reflects the new set
    expect(watermark()).toBe('2026-07-14T08:30:00.000Z')
  })

  it('replacing with nothing leaves an empty cache and a blank watermark', () => {
    cacheApplyRow(row({}))
    cacheReplaceAll([])
    expect(cacheGetAll('widget')).toEqual([])
    expect(watermark()).toBe('')
  })
})
