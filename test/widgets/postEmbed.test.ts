// @vitest-environment node

import { describe, expect, it } from 'vitest'
import { assertSafePostId, assetTryEmbedFromRow, commentEmbedFromRow, postEmbedFromRow } from '~~/server/utils/postEmbed'

const row = (artifact: unknown, kind = 'widget') => ({
  id: 'post-1',
  kind,
  artifact,
  updated_at: '2026-09-08T10:00:00Z'
})

describe('postEmbedFromRow', () => {
  it('runs the active version of a widget post, with its tree and demo data', () => {
    const embed = postEmbedFromRow(row({
      kind: 'widget',
      title: 'BTC candles',
      activeVersionId: 'v2',
      versions: [
        { id: 'v1', code: 'old()', createdAt: 1 },
        { id: 'v2', code: 'render()', createdAt: 2, files: [{ path: 'index.js', code: 'render()' }, { path: 'lib/a.js', code: 'a' }] }
      ],
      demo: { history: { 'binance:BTCUSDT:1h': [] } },
      lineage: { id: 'lin-1' },
      connectors: ['binance']
    }))

    expect(embed).toMatchObject({
      id: 'post-1',
      title: 'BTC candles',
      code: 'render()',
      lineageId: 'lin-1',
      connectors: ['binance']
    })
    expect(embed?.files?.map((f) => f.path)).toEqual(['index.js', 'lib/a.js'])
    expect(embed?.demo).toEqual({ history: { 'binance:BTCUSDT:1h': [] } })
  })

  it('falls back to the only version when the active pointer is missing', () => {
    const embed = postEmbedFromRow(row({ kind: 'widget', title: 'One', versions: [{ id: 'v1', code: 'go()' }] }))
    expect(embed?.code).toBe('go()')
    expect(embed?.files).toBeUndefined()
  })

  it('answers null for anything that cannot run', () => {
    expect(postEmbedFromRow(null)).toBeNull()
    expect(postEmbedFromRow(row({ title: 'x' }, 'text'))).toBeNull()
    expect(postEmbedFromRow(row(null))).toBeNull()
    expect(postEmbedFromRow(row({ kind: 'widget', versions: [] }))).toBeNull()
    // A locked marketplace preview publishes no code — the paywall, not a bug.
    expect(postEmbedFromRow(row({ kind: 'widget', locked: true, versions: [{ id: 'v1', code: '   ' }] }))).toBeNull()
  })

  it('names nameless widgets rather than sending an empty title', () => {
    expect(postEmbedFromRow(row({ kind: 'widget', versions: [{ id: 'v1', code: 'go()' }] }))?.title).toBe('Widget')
  })
})

describe('assertSafePostId', () => {
  it('accepts a uuid, in any case, and nothing else', () => {
    expect(assertSafePostId('E5823DD5-E2F4-4E76-B16B-270E0EAC98B1')).toBe('e5823dd5-e2f4-4e76-b16b-270e0eac98b1')
    expect(() => assertSafePostId('community:abc')).toThrow()
    expect(() => assertSafePostId('')).toThrow()
  })
})

describe('commentEmbedFromRow (0174)', () => {
  it('runs a comment widget with the same projection as a widget post', () => {
    const embed = commentEmbedFromRow({
      id: 'c1',
      artifact: { kind: 'widget', title: 'Reply chart', activeVersionId: 'v1', versions: [{ id: 'v1', code: 'go()' }] },
      updated_at: '2026-10-25T00:00:00Z'
    })
    expect(embed).toMatchObject({ id: 'c1', title: 'Reply chart', code: 'go()' })
  })

  it('has nothing to run for a plain comment or one without code', () => {
    expect(commentEmbedFromRow(null)).toBeNull()
    expect(commentEmbedFromRow({ id: 'c1', artifact: null })).toBeNull()
    expect(commentEmbedFromRow({ id: 'c1', artifact: { kind: 'widget', versions: [{ id: 'v1', code: ' ' }] } })).toBeNull()
  })
})

describe('assetTryEmbedFromRow', () => {
  const artifact = { kind: 'widget', title: 'Snake', versions: [{ id: 'v1', code: 'play()' }], lineage: { id: 'lin-s' } }

  it('runs a free listing’s public preview, keyed by the listing', () => {
    const embed = assetTryEmbedFromRow({ asset_id: 'asset-1', kind: 'widget', preview: artifact, published_at: null })
    expect(embed).toMatchObject({ id: 'asset-1', title: 'Snake', code: 'play()', lineageId: 'lin-s' })
  })

  it('has nothing to run for a locked preview or another kind', () => {
    expect(assetTryEmbedFromRow({ asset_id: 'a', kind: 'widget', preview: { ...artifact, locked: true, versions: [] } })).toBeNull()
    expect(assetTryEmbedFromRow({ asset_id: 'a', kind: 'screen', preview: artifact })).toBeNull()
    expect(assetTryEmbedFromRow(null)).toBeNull()
  })
})
