// @vitest-environment node
//
// Pure-logic tests for the Milvus connector: the result mappers + filter-expr
// helpers (client adapter) and the URI guard + path/method allow-list + error
// mapper (server util). No network — the proxy round-trip is covered in
// test/server/milvus.post.test.ts. Fixture shapes were captured live from a
// Milvus v2.4.15 standalone instance.

import { describe, it, expect } from 'vitest'
import { mapMilvusRow, mapMilvusCollectionInfo, milvusFilterExpr, buildMilvusIdExpr } from '~/connections/providers/milvus'
import { milvusBaseUrl, isAllowedMilvusPath, milvusError, MILVUS_METHODS } from '~~/server/utils/milvus'

describe('mapMilvusRow', () => {
  // A live search hit: distance + pk + dynamic fields + the default vector field.
  const raw = { distance: 0.2217814, id: 2, title: 'beta', vector: [0.9, 0.1, 0, 0], wordCount: 2000 }

  it('maps a search hit: distance becomes score, fields become the payload', () => {
    expect(mapMilvusRow(raw)).toEqual({
      id: 2,
      score: 0.2217814,
      payload: { title: 'beta', wordCount: 2000 }
    })
  })

  it('promotes the default vector field only when asked, dropping it from the payload either way', () => {
    expect(mapMilvusRow(raw, { withVector: true })).toEqual({
      id: 2,
      score: 0.2217814,
      payload: { title: 'beta', wordCount: 2000 },
      vector: [0.9, 0.1, 0, 0]
    })
  })

  it('omits score on a plain read (get/query) and honors withPayload false', () => {
    expect(mapMilvusRow({ id: 1, title: 'alpha' })).toEqual({ id: 1, payload: { title: 'alpha' } })
    expect(mapMilvusRow(raw, { withPayload: false })).toEqual({ id: 2, score: 0.2217814, payload: null })
  })
})

describe('mapMilvusCollectionInfo', () => {
  it('reads dim from the vector field params, metric from the index, status from load', () => {
    // Captured live from collections/describe on a quick-created collection.
    const raw = {
      collectionName: 'nexow_probe',
      fields: [
        { name: 'id', primaryKey: true, type: 'Int64' },
        { name: 'vector', params: [{ key: 'dim', value: '4' }], primaryKey: false, type: 'FloatVector' }
      ],
      indexes: [{ fieldName: 'vector', indexName: 'vector', metricType: 'COSINE' }],
      load: 'LoadStateLoaded'
    }
    expect(mapMilvusCollectionInfo('nexow_probe', raw)).toEqual({
      name: 'nexow_probe',
      dimension: 4,
      distance: 'COSINE',
      status: 'LoadStateLoaded'
    })
  })

  it('handles an empty / nullish response without throwing', () => {
    expect(mapMilvusCollectionInfo('x', null)).toEqual({ name: 'x' })
    expect(mapMilvusCollectionInfo('x', { fields: [{ name: 'id', type: 'Int64' }] })).toEqual({ name: 'x' })
  })
})

describe('milvusFilterExpr', () => {
  it('passes { expr } through verbatim and undefined through untouched', () => {
    expect(milvusFilterExpr({ expr: "wordCount > 1000 and title like 'a%'" })).toBe("wordCount > 1000 and title like 'a%'")
    expect(milvusFilterExpr(undefined)).toBeUndefined()
  })

  it('rejects any other filter shape instead of guessing a translation', () => {
    expect(() => milvusFilterExpr({ wordCount: { $gt: 1000 } })).toThrow(/expr/)
    expect(() => milvusFilterExpr({ expr: 'a', extra: 'b' } as Record<string, unknown>)).toThrow(/expr/)
  })
})

describe('buildMilvusIdExpr', () => {
  it('builds the pk-in-list expression for numeric and string ids', () => {
    expect(buildMilvusIdExpr([1, 2, 3])).toBe('id in [1,2,3]')
    expect(buildMilvusIdExpr(['a', 'b'])).toBe('id in ["a","b"]')
  })
})

describe('milvusBaseUrl', () => {
  it('keeps origin + base path, stripping a trailing slash', () => {
    expect(milvusBaseUrl('http://localhost:19530')).toBe('http://localhost:19530')
    expect(milvusBaseUrl('https://in01-xyz.aws-us-west-2.vectordb.zillizcloud.com:19538/')).toBe(
      'https://in01-xyz.aws-us-west-2.vectordb.zillizcloud.com:19538'
    )
    expect(milvusBaseUrl('  http://host:19530/milvus/  ')).toBe('http://host:19530/milvus')
  })

  it('throws on empty, malformed, or non-http(s) input', () => {
    expect(() => milvusBaseUrl('')).toThrow()
    expect(() => milvusBaseUrl('not a url')).toThrow()
    expect(() => milvusBaseUrl('file:///etc/passwd')).toThrow()
    expect(() => milvusBaseUrl('ftp://host')).toThrow()
  })
})

describe('isAllowedMilvusPath', () => {
  it('allows exactly the eight RESTful-v2 endpoints the adapter uses', () => {
    for (const path of [
      '/v2/vectordb/collections/list',
      '/v2/vectordb/collections/describe',
      '/v2/vectordb/collections/get_stats',
      '/v2/vectordb/entities/search',
      '/v2/vectordb/entities/get',
      '/v2/vectordb/entities/query',
      '/v2/vectordb/entities/upsert',
      '/v2/vectordb/entities/delete'
    ]) {
      expect(isAllowedMilvusPath(path), path).toBe(true)
    }
  })

  it('keeps collection drop/create and every management endpoint unreachable', () => {
    expect(isAllowedMilvusPath('/v2/vectordb/collections/drop')).toBe(false)
    expect(isAllowedMilvusPath('/v2/vectordb/collections/create')).toBe(false)
    expect(isAllowedMilvusPath('/v2/vectordb/partitions/drop')).toBe(false)
    expect(isAllowedMilvusPath('/v2/vectordb/users/create')).toBe(false)
    expect(isAllowedMilvusPath('')).toBe(false)
    expect(isAllowedMilvusPath('/v2/vectordb/entities/search/../../collections/drop')).toBe(false)
    expect(isAllowedMilvusPath('/v1/vector/search')).toBe(false)
  })
})

describe('MILVUS_METHODS', () => {
  it('forwards POST only — the RESTful v2 API has no other verb', () => {
    expect(MILVUS_METHODS.has('POST')).toBe(true)
    expect(MILVUS_METHODS.has('GET')).toBe(false)
    expect(MILVUS_METHODS.has('DELETE')).toBe(false)
  })
})

describe('milvusError', () => {
  it('prefers the { message } body and falls back to the thrown message', () => {
    expect(milvusError({ statusCode: 401, data: { message: 'auth check failure' } })).toEqual({
      statusCode: 401,
      statusMessage: 'auth check failure'
    })
    expect(milvusError({ data: 'Bad gateway' })).toEqual({ statusCode: 502, statusMessage: 'Bad gateway' })
    expect(milvusError({ message: 'network down' })).toEqual({ statusCode: 502, statusMessage: 'network down' })
  })
})
