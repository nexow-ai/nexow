// @vitest-environment node
// cache.ts — the in-memory working set of cloud mode. Rows apply live/tombstoned,
// and the updatedAt watermark (the realtime catch-up cursor) only ever advances.
import { describe, it, expect, afterEach } from 'vitest'
import type { DocRow } from '~/sync/docTypes'
import {
  cacheApplyRow,
  cacheChildEntries,
  cacheChildOwners,
  cacheDelete,
  cacheReplaceAll,
  cacheGet,
  cacheGetAll,
  cacheHas,
  cacheSet,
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

// The owner index behind cacheChildEntries. `widget-version` and `widget-chat` are
// append-only and unbounded, and a widget mount asks "which of these are mine?" — a
// question that used to copy the whole bucket and prefix-filter it, once per widget.
describe('child-doc owner index', () => {
  it('returns only the asked-for widget\'s children', () => {
    cacheSet('widget-version', 'w1:v1', { widgetId: 'w1', version: { id: 'v1' } })
    cacheSet('widget-version', 'w1:v2', { widgetId: 'w1', version: { id: 'v2' } })
    cacheSet('widget-version', 'w2:v1', { widgetId: 'w2', version: { id: 'v1' } })

    expect(cacheChildEntries('widget-version', 'w1').map(([id]) => id).sort())
      .toEqual(['w1:v1', 'w1:v2'])
    expect(cacheChildEntries('widget-version', 'w2').map(([id]) => id)).toEqual(['w2:v1'])
    expect(cacheChildEntries('widget-version', 'nobody')).toEqual([])
  })

  it('does not confuse a widget with one whose id starts the same', () => {
    cacheSet('widget-version', 'w1:v1', { id: 'a' })
    cacheSet('widget-version', 'w10:v1', { id: 'b' })

    expect(cacheChildEntries('widget-version', 'w1').map(([id]) => id)).toEqual(['w1:v1'])
    expect(cacheChildEntries('widget-version', 'w10').map(([id]) => id)).toEqual(['w10:v1'])
  })

  it('drops an entry from the index when its doc is deleted', () => {
    cacheSet('widget-chat', 'w1:m1', { seq: 0 })
    cacheSet('widget-chat', 'w1:m2', { seq: 1 })

    cacheDelete('widget-chat', 'w1:m1')

    expect(cacheChildEntries('widget-chat', 'w1').map(([id]) => id)).toEqual(['w1:m2'])
    cacheDelete('widget-chat', 'w1:m2')
    expect(cacheChildOwners('widget-chat')).toEqual([])
  })

  it('a tombstone row removes the child from the index', () => {
    cacheApplyRow(row({ collection: 'widget-version', docId: 'w1:v1', data: { id: 'v1' } }))
    expect(cacheChildOwners('widget-version')).toEqual(['w1'])

    cacheApplyRow(row({ collection: 'widget-version', docId: 'w1:v1', data: null, deleted: true }))

    expect(cacheChildEntries('widget-version', 'w1')).toEqual([])
    expect(cacheChildOwners('widget-version')).toEqual([])
  })

  it('is rebuilt by a clean replace and cleared with the cache', () => {
    cacheSet('widget-version', 'stale:v1', { id: 'v1' })

    cacheReplaceAll([
      row({ collection: 'widget-version', docId: 'w9:v1', data: { id: 'v1' } })
    ])

    expect(cacheChildOwners('widget-version')).toEqual(['w9'])
    expect(cacheChildEntries('widget-version', 'stale')).toEqual([])
  })

  it('falls back to a prefix scan for a collection with no owner index', () => {
    cacheSet('state', 'w1:extra', { a: 1 })
    cacheSet('state', 'w2:extra', { a: 2 })

    expect(cacheChildEntries('state', 'w1').map(([id]) => id)).toEqual(['w1:extra'])
  })
})
