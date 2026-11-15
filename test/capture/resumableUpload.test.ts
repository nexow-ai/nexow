// @vitest-environment node
//
// ~/capture/resumableUpload — TUS uploads to Supabase Storage. What must hold:
//   * hosted projects upload through the direct storage hostname;
//   * the file goes in 6 MB chunks (Supabase's only accepted size), each PATCH at the
//     server's offset, with the user's token and the project key;
//   * a dropped chunk resumes from where the SERVER says it got to, not from zero;
//   * a refusal (too large, forbidden) fails at once instead of retrying.

import { describe, expect, it, vi } from 'vitest'
import { TUS_CHUNK_BYTES, tusEndpoint, tusMetadata, uploadResumable, ResumableUploadError } from '~/capture/resumableUpload'

const MB = 1024 * 1024

function decodeMetadata(header: string): Record<string, string> {
  return Object.fromEntries(header.split(',').map((pair) => {
    const [k, v] = pair.split(' ')
    return [k, new TextDecoder().decode(Uint8Array.from(atob(v!), (c) => c.charCodeAt(0)))]
  }))
}

/** A fake TUS server: records requests, tracks the offset, can drop chosen PATCHes. */
function server(opts: { createStatus?: number, failPatch?: Set<number>, patchStatus?: number } = {}) {
  let offset = 0
  let patches = 0
  const requests: { method: string, url: string, headers: Record<string, string>, size?: number }[] = []
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    const headers = Object.fromEntries(Object.entries(init.headers as Record<string, string>))
    const method = init.method!
    const size = init.body instanceof Blob ? init.body.size : undefined
    requests.push({ method, url, headers, size })
    if (method === 'POST') {
      return new Response(null, { status: opts.createStatus ?? 201, headers: { Location: '/storage/v1/upload/resumable/abc123' } })
    }
    if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'Upload-Offset': String(offset) } })
    patches++
    if (opts.patchStatus) return new Response(null, { status: opts.patchStatus })
    if (opts.failPatch?.has(patches)) {
      // The bytes landed, then the connection died before the answer.
      offset += size!
      throw new TypeError('network')
    }
    expect(Number(headers['Upload-Offset'])).toBe(offset)
    offset += size!
    return new Response(null, { status: 204, headers: { 'Upload-Offset': String(offset) } })
  })
  return { fetchImpl, requests }
}

const base = {
  supabaseUrl: 'https://abcd1234.supabase.co',
  accessToken: 'user-jwt',
  apiKey: 'anon',
  bucket: 'profile-posts',
  objectName: 'me/room-live/s.webm',
  contentType: 'video/webm',
  sleep: async () => {}
}

describe('tusEndpoint / tusMetadata', () => {
  it('uses the direct storage hostname for hosted projects, the URL as-is otherwise', () => {
    expect(tusEndpoint('https://abcd1234.supabase.co')).toBe('https://abcd1234.storage.supabase.co/storage/v1/upload/resumable')
    expect(tusEndpoint('http://localhost:54321')).toBe('http://localhost:54321/storage/v1/upload/resumable')
  })

  it('encodes metadata values as base64 (UTF-8 safe)', () => {
    expect(decodeMetadata(tusMetadata({ objectName: 'a/ñ.webm', bucketName: 'b' }))).toEqual({ objectName: 'a/ñ.webm', bucketName: 'b' })
  })
})

describe('uploadResumable', () => {
  it('creates the upload, then sends 6 MB chunks at the server\'s offset', async () => {
    const { fetchImpl, requests } = server()
    const progress: number[] = []
    const file = new Blob([new Uint8Array(13 * MB)])
    await uploadResumable({ ...base, file, upsert: true, fetchImpl: fetchImpl as unknown as typeof fetch, onProgress: (sent) => progress.push(sent) })

    const [create, ...patches] = requests
    expect(create!.url).toBe('https://abcd1234.storage.supabase.co/storage/v1/upload/resumable')
    expect(create!.headers).toMatchObject({ 'Upload-Length': String(13 * MB), authorization: 'Bearer user-jwt', apikey: 'anon', 'x-upsert': 'true', 'Tus-Resumable': '1.0.0' })
    expect(decodeMetadata(create!.headers['Upload-Metadata']!)).toMatchObject({ bucketName: 'profile-posts', objectName: 'me/room-live/s.webm', contentType: 'video/webm' })
    expect(patches.map((p) => p.url)).toEqual(Array(3).fill('https://abcd1234.storage.supabase.co/storage/v1/upload/resumable/abc123'))
    expect(patches.map((p) => p.size)).toEqual([TUS_CHUNK_BYTES, TUS_CHUNK_BYTES, MB])
    expect(progress.at(-1)).toBe(13 * MB)
  })

  it('resumes a dropped chunk from where the server got to', async () => {
    const { fetchImpl, requests } = server({ failPatch: new Set([2]) })
    const file = new Blob([new Uint8Array(13 * MB)])
    await uploadResumable({ ...base, file, fetchImpl: fetchImpl as unknown as typeof fetch })
    const methods = requests.map((r) => r.method)
    expect(methods).toEqual(['POST', 'PATCH', 'PATCH', 'HEAD', 'PATCH'])
    // The second chunk had landed, so the next PATCH starts at 12 MB, not 6 MB.
    expect(requests.at(-1)!.headers['Upload-Offset']).toBe(String(2 * TUS_CHUNK_BYTES))
  })

  it('fails at once when the server refuses the upload', async () => {
    const { fetchImpl } = server({ createStatus: 413 })
    await expect(uploadResumable({ ...base, file: new Blob(['x']), fetchImpl: fetchImpl as unknown as typeof fetch }))
      .rejects.toMatchObject({ status: 413 })
  })

  it('does not retry a forbidden chunk', async () => {
    const { fetchImpl, requests } = server({ patchStatus: 403 })
    const err = await uploadResumable({ ...base, file: new Blob(['x']), fetchImpl: fetchImpl as unknown as typeof fetch }).catch((e) => e)
    expect(err).toBeInstanceOf(ResumableUploadError)
    expect(err.status).toBe(403)
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1)
  })

  it('gives up after its retries when the network stays down', async () => {
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === 'POST') return new Response(null, { status: 201, headers: { Location: 'https://x/u/1' } })
      throw new TypeError('offline')
    })
    const err = await uploadResumable({ ...base, file: new Blob(['x']), retryDelays: [0, 0], fetchImpl: fetchImpl as unknown as typeof fetch }).catch((e) => e)
    expect(err).toMatchObject({ status: 0 })
    expect(fetchImpl.mock.calls.filter(([, i]) => (i as RequestInit).method === 'PATCH')).toHaveLength(3)
  })
})
