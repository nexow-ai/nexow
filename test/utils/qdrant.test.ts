// @vitest-environment node
//
// Pure-logic tests for the Qdrant connector: the result mappers (client adapter)
// and the URL/SSRF guard + path/method allow-list + error mapper (server util). No
// network — the proxy round-trip is covered in test/server/qdrant.post.test.ts.

import { describe, it, expect } from 'vitest'
import { mapQdrantPoint, mapCollectionInfo, mapWriteResult } from '~/connections/providers/qdrant'
import { qdrantBaseUrl, isAllowedQdrantPath, qdrantError, QDRANT_METHODS } from '~~/server/utils/qdrant'

describe('mapQdrantPoint', () => {
  it('maps a search hit (id + score + payload)', () => {
    expect(mapQdrantPoint({ id: 7, score: 0.92, payload: { title: 'Hi' } })).toEqual({
      id: 7,
      score: 0.92,
      payload: { title: 'Hi' }
    })
  })

  it('omits score on a plain read and keeps payload null when absent', () => {
    expect(mapQdrantPoint({ id: 'abc' })).toEqual({ id: 'abc', payload: null })
  })

  it('includes the vector only when present', () => {
    expect(mapQdrantPoint({ id: 1, vector: [0.1, 0.2] })).toEqual({ id: 1, payload: null, vector: [0.1, 0.2] })
    expect('vector' in mapQdrantPoint({ id: 1, vector: null })).toBe(false)
  })
})

describe('mapCollectionInfo', () => {
  it('reads size + distance for a single (unnamed) vector config', () => {
    const raw = {
      status: 'green',
      points_count: 1280,
      config: { params: { vectors: { size: 768, distance: 'Cosine' } } }
    }
    expect(mapCollectionInfo('docs', raw)).toEqual({
      name: 'docs',
      status: 'green',
      pointsCount: 1280,
      dimension: 768,
      distance: 'Cosine'
    })
  })

  it('leaves dimension/distance unset for named multi-vector configs', () => {
    const raw = { points_count: 5, config: { params: { vectors: { text: { size: 384, distance: 'Dot' } } } } }
    expect(mapCollectionInfo('multi', raw)).toEqual({ name: 'multi', pointsCount: 5 })
  })

  it('handles an empty / nullish response without throwing', () => {
    expect(mapCollectionInfo('x', null)).toEqual({ name: 'x' })
    expect(mapCollectionInfo('x', {})).toEqual({ name: 'x' })
  })
})

describe('mapWriteResult', () => {
  it('maps a write ack', () => {
    expect(mapWriteResult({ operation_id: 12, status: 'completed' })).toEqual({ status: 'completed', operationId: 12 })
  })

  it('falls back to unknown status and omits operationId when absent', () => {
    expect(mapWriteResult(null)).toEqual({ status: 'unknown' })
    expect(mapWriteResult({ status: 'acknowledged' })).toEqual({ status: 'acknowledged' })
  })
})

describe('qdrantBaseUrl', () => {
  it('keeps origin + base path, stripping a trailing slash and query', () => {
    expect(qdrantBaseUrl('http://localhost:6333')).toBe('http://localhost:6333')
    expect(qdrantBaseUrl('https://xyz.cloud.qdrant.io:6333/')).toBe('https://xyz.cloud.qdrant.io:6333')
    expect(qdrantBaseUrl('  http://host:6333/qdrant/  ')).toBe('http://host:6333/qdrant')
  })

  it('throws on empty, malformed, or non-http(s) input', () => {
    expect(() => qdrantBaseUrl('')).toThrow()
    expect(() => qdrantBaseUrl('not a url')).toThrow()
    expect(() => qdrantBaseUrl('file:///etc/passwd')).toThrow()
    expect(() => qdrantBaseUrl('ftp://host')).toThrow()
  })
})

describe('isAllowedQdrantPath', () => {
  it('allows the collections + points surface', () => {
    expect(isAllowedQdrantPath('/collections')).toBe(true)
    expect(isAllowedQdrantPath('/collections/docs')).toBe(true)
    expect(isAllowedQdrantPath('/collections/docs/points/search')).toBe(true)
    expect(isAllowedQdrantPath('/collections/docs/points?wait=true')).toBe(true)
  })

  it('rejects other paths and traversal', () => {
    expect(isAllowedQdrantPath('')).toBe(false)
    expect(isAllowedQdrantPath('/cluster')).toBe(false)
    expect(isAllowedQdrantPath('/collectionsX')).toBe(false)
    expect(isAllowedQdrantPath('/collections/../cluster')).toBe(false)
  })
})

describe('QDRANT_METHODS', () => {
  it('forwards GET/POST/PUT but never DELETE (no collection drops)', () => {
    expect(QDRANT_METHODS.has('GET')).toBe(true)
    expect(QDRANT_METHODS.has('POST')).toBe(true)
    expect(QDRANT_METHODS.has('PUT')).toBe(true)
    expect(QDRANT_METHODS.has('DELETE')).toBe(false)
  })
})

describe('qdrantError', () => {
  it('prefers the Qdrant { status: { error } } message', () => {
    expect(qdrantError({ statusCode: 404, data: { status: { error: "Collection `x` doesn't exist" } } })).toEqual({
      statusCode: 404,
      statusMessage: "Collection `x` doesn't exist"
    })
  })

  it('falls back to a string body / thrown message and defaults the status', () => {
    expect(qdrantError({ data: 'Not found' })).toEqual({ statusCode: 502, statusMessage: 'Not found' })
    expect(qdrantError({ message: 'network down' })).toEqual({ statusCode: 502, statusMessage: 'network down' })
  })
})
