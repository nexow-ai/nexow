// @vitest-environment node
//
// Pure-logic tests for the Pinecone connector: the result mappers (client
// adapter) and the index-host guard + path/method allow-list + error mapper
// (server util). No network — the proxy round-trip is covered in
// test/server/pinecone.post.test.ts. Fixture shapes follow the 2026-04
// data-plane API reference (docs.pinecone.io).

import { describe, it, expect } from 'vitest'
import { mapPineconeVector, mapPineconeNamespaceInfo, mapPineconeNamespaces } from '~/connections/providers/pinecone'
import {
  pineconeBaseUrl,
  isAllowedPineconePath,
  pineconeError,
  PINECONE_METHODS,
  PINECONE_API_VERSION
} from '~~/server/utils/pinecone'

describe('mapPineconeVector', () => {
  it('maps a query match (id + score + metadata)', () => {
    expect(mapPineconeVector({ id: 'vec1', score: 0.92, metadata: { genre: 'drama' } })).toEqual({
      id: 'vec1',
      score: 0.92,
      payload: { genre: 'drama' }
    })
  })

  it('includes values as the vector only when asked', () => {
    const raw = { id: 'vec1', values: [0.1, 0.2], metadata: { genre: 'drama' } }
    expect(mapPineconeVector(raw, { withVector: true })).toEqual({
      id: 'vec1',
      payload: { genre: 'drama' },
      vector: [0.1, 0.2]
    })
    expect('vector' in mapPineconeVector(raw)).toBe(false)
  })

  it('honors withPayload false and keeps payload null when metadata is absent', () => {
    expect(mapPineconeVector({ id: 'vec1', metadata: { a: 1 } }, { withPayload: false })).toEqual({ id: 'vec1', payload: null })
    expect(mapPineconeVector({ id: 'vec2' })).toEqual({ id: 'vec2', payload: null })
  })
})

describe('mapPineconeNamespaceInfo / mapPineconeNamespaces', () => {
  // Realistic /describe_index_stats response — note the default namespace ''.
  const stats = {
    namespaces: { '': { vectorCount: 50 }, 'ns1': { vectorCount: 20 } },
    dimension: 1024,
    indexFullness: 0,
    totalVectorCount: 70
  }

  it('keeps the raw empty-string name for the default namespace', () => {
    expect(mapPineconeNamespaces(stats)).toEqual([
      { name: '', pointsCount: 50, dimension: 1024 },
      { name: 'ns1', pointsCount: 20, dimension: 1024 }
    ])
  })

  it('reports 0 points for a namespace the stats do not mention', () => {
    expect(mapPineconeNamespaceInfo('ghost', stats)).toEqual({ name: 'ghost', pointsCount: 0, dimension: 1024 })
  })

  it('handles an empty index without namespaces', () => {
    expect(mapPineconeNamespaces({ dimension: 8, totalVectorCount: 0 })).toEqual([])
  })
})

describe('pineconeBaseUrl', () => {
  it('upgrades the bare host shown in the Pinecone console to https', () => {
    expect(pineconeBaseUrl('my-index-abc123.svc.us-east-1.pinecone.io')).toBe('https://my-index-abc123.svc.us-east-1.pinecone.io')
  })

  it('keeps full URLs, stripping a trailing slash — http stays allowed for Pinecone Local', () => {
    expect(pineconeBaseUrl('https://my-index.svc.us-east-1.pinecone.io/')).toBe('https://my-index.svc.us-east-1.pinecone.io')
    expect(pineconeBaseUrl('http://localhost:5081')).toBe('http://localhost:5081')
  })

  it('throws on empty, malformed, or non-http(s) input', () => {
    expect(() => pineconeBaseUrl('')).toThrow()
    expect(() => pineconeBaseUrl('not a url')).toThrow()
    expect(() => pineconeBaseUrl('ftp://host')).toThrow()
  })
})

describe('isAllowedPineconePath', () => {
  it('allows exactly the six data-plane endpoints', () => {
    expect(isAllowedPineconePath('/query')).toBe(true)
    expect(isAllowedPineconePath('/describe_index_stats')).toBe(true)
    expect(isAllowedPineconePath('/vectors/fetch?ids=a&ids=b&namespace=ns')).toBe(true)
    expect(isAllowedPineconePath('/vectors/list?namespace=ns&limit=50')).toBe(true)
    expect(isAllowedPineconePath('/vectors/upsert')).toBe(true)
    expect(isAllowedPineconePath('/vectors/delete')).toBe(true)
  })

  it('rejects the control plane, unknown paths and traversal', () => {
    expect(isAllowedPineconePath('')).toBe(false)
    expect(isAllowedPineconePath('/indexes')).toBe(false)
    expect(isAllowedPineconePath('/vectors')).toBe(false)
    expect(isAllowedPineconePath('/vectors/update')).toBe(false)
    expect(isAllowedPineconePath('/query/../indexes')).toBe(false)
  })
})

describe('PINECONE_METHODS / PINECONE_API_VERSION', () => {
  it('forwards GET/POST only (vector deletion is a POST)', () => {
    expect(PINECONE_METHODS.has('GET')).toBe(true)
    expect(PINECONE_METHODS.has('POST')).toBe(true)
    expect(PINECONE_METHODS.has('DELETE')).toBe(false)
  })

  it('pins a well-formed API version', () => {
    expect(PINECONE_API_VERSION).toMatch(/^\d{4}-\d{2}$/)
  })
})

describe('pineconeError', () => {
  it('prefers the Pinecone { error: { message } } shape (captured live)', () => {
    expect(pineconeError({ statusCode: 403, data: { error: { code: 'FORBIDDEN', message: 'Invalid API version' }, status: 403 } })).toEqual({
      statusCode: 403,
      statusMessage: 'Invalid API version'
    })
  })

  it('handles the bare-string body Pinecone sometimes sends and defaults the status', () => {
    expect(pineconeError({ statusCode: 401, data: 'Invalid API key' })).toEqual({ statusCode: 401, statusMessage: 'Invalid API key' })
    expect(pineconeError({ message: 'network down' })).toEqual({ statusCode: 502, statusMessage: 'network down' })
  })
})
