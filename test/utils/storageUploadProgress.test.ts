// @vitest-environment happy-dom
//
// Media uploads report progress: a multipart PUT to a signed upload URL through XHR,
// whose upload events say how far it is. Small files and callers without a progress
// callback keep the plain upload.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROGRESS_MIN_BYTES, uploadWithProgress } from '~/utils/storageUploadProgress'

function client() {
  const api = {
    headers: { apikey: 'anon', Authorization: 'Bearer jwt' },
    upload: vi.fn(async () => ({ error: null })),
    createSignedUploadUrl: vi.fn(async () => ({ data: { signedUrl: 'https://s.test/object/upload/sign/b/p?token=t', token: 't', path: 'p' }, error: null }))
  }
  return { api, db: { storage: { from: vi.fn(() => api) } } as never }
}

class FakeXhr {
  static last: FakeXhr | null = null
  status = 0
  responseText = ''
  headers: Record<string, string> = {}
  upload: { onprogress: ((e: { lengthComputable: boolean, loaded: number, total: number }) => void) | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  method = ''
  url = ''
  body: unknown = null
  constructor() { FakeXhr.last = this }
  open(method: string, url: string) { this.method = method; this.url = url }
  setRequestHeader(k: string, v: string) { this.headers[k] = v }
  send(body: unknown) { this.body = body }
}

afterEach(() => vi.unstubAllGlobals())

describe('uploadWithProgress', () => {
  it('keeps the plain upload without a progress callback or for a small file', async () => {
    const { api, db } = client()
    await uploadWithProgress(db, 'b', 'p', new Blob(['x']))
    const progress = vi.fn()
    await uploadWithProgress(db, 'b', 'p', new Blob(['x']), { onProgress: progress })
    expect(api.upload).toHaveBeenCalledTimes(2)
    expect(api.createSignedUploadUrl).not.toHaveBeenCalled()
    expect(progress).toHaveBeenLastCalledWith(1)
  })

  it('PUTs a big file to a signed upload URL and reports its progress', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr)
    const { api, db } = client()
    const progress = vi.fn()
    const done = uploadWithProgress(db, 'b', 'p', new Blob([new Uint8Array(PROGRESS_MIN_BYTES + 1)], { type: 'video/mp4' }), { onProgress: progress, contentType: 'video/mp4' })
    await vi.waitFor(() => expect(FakeXhr.last?.body).toBeTruthy())
    const xhr = FakeXhr.last!
    expect(api.createSignedUploadUrl).toHaveBeenCalledWith('p', { upsert: false })
    expect(xhr.method).toBe('PUT')
    expect(xhr.url).toContain('token=t')
    expect(xhr.headers).toMatchObject({ apikey: 'anon', Authorization: 'Bearer jwt', 'x-upsert': 'false' })
    xhr.upload.onprogress!({ lengthComputable: true, loaded: 50, total: 100 })
    expect(progress).toHaveBeenLastCalledWith(0.5)
    xhr.status = 200
    xhr.onload!()
    expect(await done).toEqual({ error: null })
    expect(progress).toHaveBeenLastCalledWith(1)
  })

  it('returns the server refusal as an error', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr)
    const { db } = client()
    const done = uploadWithProgress(db, 'b', 'p', new Blob([new Uint8Array(PROGRESS_MIN_BYTES + 1)]), { onProgress: () => {} })
    await vi.waitFor(() => expect(FakeXhr.last?.body).toBeTruthy())
    FakeXhr.last!.status = 413
    FakeXhr.last!.responseText = 'Payload too large'
    FakeXhr.last!.onload!()
    expect((await done).error?.message).toContain('413')
  })
})
