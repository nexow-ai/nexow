// @vitest-environment node
//
// Pure-logic tests for the Weaviate connector: the GraphQL query builders +
// result mappers (client adapter) and the URL/SSRF guard + method-aware path
// allow-list + error mapper (server util). No network — the proxy round-trip is
// covered in test/server/weaviate.post.test.ts. Fixture shapes were captured
// live from a Weaviate 1.27 instance.

import { describe, it, expect } from 'vitest'
import {
  gqlValue,
  scalarProps,
  buildSearchQuery,
  buildAggregateQuery,
  mapWeaviateHit,
  mapWeaviateObject,
  mapWeaviateClassInfo,
  mapBatchDeleteResult
} from '~/connections/providers/weaviate'
import { weaviateBaseUrl, isAllowedWeaviatePath, weaviateError, WEAVIATE_METHODS } from '~~/server/utils/weaviate'

describe('gqlValue', () => {
  it('serializes a Weaviate where-filter with operator as a bare enum', () => {
    expect(gqlValue({ path: ['wordCount'], operator: 'GreaterThan', valueInt: 1000 })).toBe(
      '{path: ["wordCount"], operator: GreaterThan, valueInt: 1000}'
    )
  })

  it('quotes ordinary strings and recurses through operands', () => {
    expect(gqlValue({ operator: 'And', operands: [{ path: ['title'], operator: 'Equal', valueText: 'a"b' }] })).toBe(
      '{operator: And, operands: [{path: ["title"], operator: Equal, valueText: "a\\"b"}]}'
    )
  })

  it('drops keys that are not valid GraphQL names (no injection through keys)', () => {
    expect(gqlValue({ 'bad key) { x': 1, valueInt: 2 })).toBe('{valueInt: 2}')
  })
})

describe('scalarProps', () => {
  it('keeps primitive props and skips cross-references / geo / object props', () => {
    const cls = {
      properties: [
        { name: 'title', dataType: ['text'] },
        { name: 'wordCount', dataType: ['int'] },
        { name: 'tags', dataType: ['text[]'] },
        { name: 'author', dataType: ['Author'] }, // cross-reference
        { name: 'location', dataType: ['geoCoordinates'] },
        { name: 'metaBlob', dataType: ['object'] }
      ]
    }
    expect(scalarProps(cls)).toEqual(['title', 'wordCount', 'tags'])
  })

  it('handles an empty / nullish schema', () => {
    expect(scalarProps(null)).toEqual([])
    expect(scalarProps({})).toEqual([])
  })
})

describe('buildSearchQuery', () => {
  it('builds a nearVector query with props, where and _additional', () => {
    const q = buildSearchQuery({
      className: 'NexowDoc',
      props: ['title', 'wordCount'],
      limit: 5,
      vector: [0.1, 0.2],
      where: { path: ['wordCount'], operator: 'GreaterThan', valueInt: 60 },
      withVector: false
    })
    expect(q).toBe(
      '{ Get { NexowDoc(nearVector: {vector: [0.1, 0.2]}, limit: 5, where: {path: ["wordCount"], operator: GreaterThan, valueInt: 60}) { title wordCount _additional { id distance } } } }'
    )
  })

  it('builds a nearObject (search-by-example) query with vector included', () => {
    const q = buildSearchQuery({ className: 'NexowDoc', props: [], limit: 3, nearObjectId: 'abc-uuid', withVector: true })
    expect(q).toBe('{ Get { NexowDoc(nearObject: {id: "abc-uuid"}, limit: 3) { _additional { id distance vector } } } }')
  })

  it('translates scoreThreshold into a nearVector distance bound and targets named vectors', () => {
    const q = buildSearchQuery({ className: 'Doc', props: [], limit: 1, vector: [1], targetVector: 'body', maxDistance: 0.25 })
    expect(q).toContain('nearVector: {vector: [1], targetVectors: ["body"], distance: 0.25}')
  })

  it('rejects a class name that could smuggle GraphQL', () => {
    expect(() => buildSearchQuery({ className: 'Bad) { x', props: [], limit: 1, vector: [1] })).toThrow()
    expect(() => buildAggregateQuery('')).toThrow()
  })
})

describe('buildAggregateQuery', () => {
  it('counts a class, optionally filtered', () => {
    expect(buildAggregateQuery('NexowDoc')).toBe('{ Aggregate { NexowDoc { meta { count } } } }')
    expect(buildAggregateQuery('NexowDoc', { path: ['wordCount'], operator: 'GreaterThan', valueInt: 60 })).toBe(
      '{ Aggregate { NexowDoc(where: {path: ["wordCount"], operator: GreaterThan, valueInt: 60}) { meta { count } } } }'
    )
  })
})

describe('mapWeaviateHit', () => {
  it('maps a Get hit: score = 1 - distance, props become the payload', () => {
    const raw = {
      _additional: { distance: 0.25, id: '00000000-0000-0000-0000-000000000002', vector: [0.9, 0.1] },
      title: 'beta',
      wordCount: 2000
    }
    expect(mapWeaviateHit(raw)).toEqual({
      id: '00000000-0000-0000-0000-000000000002',
      score: 0.75,
      payload: { title: 'beta', wordCount: 2000 },
      vector: [0.9, 0.1]
    })
  })

  it('nulls the payload when nothing was selected and omits score without distance', () => {
    expect(mapWeaviateHit({ _additional: { id: 'x' } })).toEqual({ id: 'x', payload: null })
  })
})

describe('mapWeaviateObject', () => {
  const raw = {
    class: 'NexowDoc',
    id: '00000000-0000-0000-0000-000000000002',
    properties: { title: 'beta', wordCount: 2000 },
    vector: [0.9, 0.1, 0, 0]
  }

  it('maps a REST object, honoring withPayload/withVector', () => {
    expect(mapWeaviateObject(raw, { withVector: true })).toEqual({
      id: '00000000-0000-0000-0000-000000000002',
      payload: { title: 'beta', wordCount: 2000 },
      vector: [0.9, 0.1, 0, 0]
    })
    expect(mapWeaviateObject(raw)).toEqual({
      id: '00000000-0000-0000-0000-000000000002',
      payload: { title: 'beta', wordCount: 2000 }
    })
    expect(mapWeaviateObject(raw, { withPayload: false })).toEqual({ id: '00000000-0000-0000-0000-000000000002', payload: null })
  })

  it('surfaces named vectors when the flat vector is absent', () => {
    expect(mapWeaviateObject({ id: 'x', vectors: { body: [0.1] } }, { withVector: true })).toEqual({
      id: 'x',
      payload: null,
      vector: { body: [0.1] }
    })
  })
})

describe('mapWeaviateClassInfo', () => {
  it('reads the distance metric; dimension only when a vectorizer module declares it', () => {
    expect(mapWeaviateClassInfo({ class: 'NexowDoc', vectorIndexConfig: { distance: 'cosine' } })).toEqual({
      name: 'NexowDoc',
      distance: 'cosine'
    })
    expect(
      mapWeaviateClassInfo({
        class: 'Article',
        vectorIndexConfig: { distance: 'cosine' },
        moduleConfig: { 'text2vec-openai': { dimensions: 1536 } }
      })
    ).toEqual({ name: 'Article', distance: 'cosine', dimension: 1536 })
  })

  it('handles an empty / nullish class without throwing', () => {
    expect(mapWeaviateClassInfo(null)).toEqual({ name: '' })
  })
})

describe('mapBatchDeleteResult', () => {
  it('reports completed, or partial when some deletions failed', () => {
    expect(mapBatchDeleteResult({ results: { failed: 0 } })).toEqual({ status: 'completed' })
    expect(mapBatchDeleteResult({ results: { failed: 2 } })).toEqual({ status: 'partial' })
    expect(mapBatchDeleteResult(null)).toEqual({ status: 'completed' })
  })
})

describe('weaviateBaseUrl', () => {
  it('keeps origin + base path, stripping a trailing slash', () => {
    expect(weaviateBaseUrl('http://localhost:8080')).toBe('http://localhost:8080')
    expect(weaviateBaseUrl('https://my-cluster.weaviate.network/')).toBe('https://my-cluster.weaviate.network')
    expect(weaviateBaseUrl('  http://host:8080/weaviate/  ')).toBe('http://host:8080/weaviate')
  })

  it('throws on empty, malformed, or non-http(s) input', () => {
    expect(() => weaviateBaseUrl('')).toThrow()
    expect(() => weaviateBaseUrl('not a url')).toThrow()
    expect(() => weaviateBaseUrl('file:///etc/passwd')).toThrow()
    expect(() => weaviateBaseUrl('ftp://host')).toThrow()
  })
})

describe('isAllowedWeaviatePath', () => {
  it('allows the schema/objects/graphql surface per method', () => {
    expect(isAllowedWeaviatePath('GET', '/v1/schema')).toBe(true)
    expect(isAllowedWeaviatePath('GET', '/v1/schema/NexowDoc')).toBe(true)
    expect(isAllowedWeaviatePath('GET', '/v1/objects?class=NexowDoc&limit=50&after=uuid')).toBe(true)
    expect(isAllowedWeaviatePath('GET', '/v1/objects/NexowDoc/some-uuid?include=vector')).toBe(true)
    expect(isAllowedWeaviatePath('POST', '/v1/graphql')).toBe(true)
    expect(isAllowedWeaviatePath('POST', '/v1/objects')).toBe(true)
    expect(isAllowedWeaviatePath('PUT', '/v1/objects/NexowDoc/some-uuid')).toBe(true)
    expect(isAllowedWeaviatePath('DELETE', '/v1/objects/NexowDoc/some-uuid')).toBe(true)
    expect(isAllowedWeaviatePath('DELETE', '/v1/batch/objects')).toBe(true)
  })

  it('never lets DELETE reach the schema (class drop) or anything else', () => {
    expect(isAllowedWeaviatePath('DELETE', '/v1/schema/NexowDoc')).toBe(false)
    expect(isAllowedWeaviatePath('DELETE', '/v1/schema')).toBe(false)
    expect(isAllowedWeaviatePath('DELETE', '/v1/objects')).toBe(false)
  })

  it('rejects other paths, methods out of place, and traversal', () => {
    expect(isAllowedWeaviatePath('GET', '')).toBe(false)
    expect(isAllowedWeaviatePath('GET', '/v1/nodes')).toBe(false)
    expect(isAllowedWeaviatePath('GET', '/v1/graphql')).toBe(false)
    expect(isAllowedWeaviatePath('POST', '/v1/schema')).toBe(false) // class create is not exposed
    expect(isAllowedWeaviatePath('POST', '/v1/batch/objects')).toBe(false) // batch create is not exposed
    expect(isAllowedWeaviatePath('PUT', '/v1/schema/NexowDoc')).toBe(false)
    expect(isAllowedWeaviatePath('GET', '/v1/objects/../schema')).toBe(false)
    expect(isAllowedWeaviatePath('GET', '/v2/objects')).toBe(false)
  })
})

describe('WEAVIATE_METHODS', () => {
  it('forwards GET/POST/PUT/DELETE (deletes are path-pinned) but nothing else', () => {
    expect(WEAVIATE_METHODS.has('GET')).toBe(true)
    expect(WEAVIATE_METHODS.has('POST')).toBe(true)
    expect(WEAVIATE_METHODS.has('PUT')).toBe(true)
    expect(WEAVIATE_METHODS.has('DELETE')).toBe(true)
    expect(WEAVIATE_METHODS.has('PATCH')).toBe(false)
  })
})

describe('weaviateError', () => {
  it('prefers the Weaviate { error: [{ message }] } shape', () => {
    expect(weaviateError({ statusCode: 422, data: { error: [{ message: "id 'x' already exists" }] } })).toEqual({
      statusCode: 422,
      statusMessage: "id 'x' already exists"
    })
  })

  it('falls back to a string body / thrown message and defaults the status', () => {
    expect(weaviateError({ data: 'Not found' })).toEqual({ statusCode: 502, statusMessage: 'Not found' })
    expect(weaviateError({ message: 'network down' })).toEqual({ statusCode: 502, statusMessage: 'network down' })
  })
})
