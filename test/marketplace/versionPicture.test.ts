// The picture a publish door shows is the picture it ships, so the order pictures arrive in
// must never let a worse one win: an uploaded picture that loads late can't paint over a
// capture, and an old capture can't undo a Retake.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { isRef } from 'vue'
import { loadHostedPicture, versionPicture } from '~/marketplace/versionPicture'

const STORED = 'data:image/jpeg;base64,c3RvcmVk'
const HOSTED = 'data:image/jpeg;base64,aG9zdGVk'
const SHOT_1 = 'data:image/jpeg;base64,c2hvdDE='
const SHOT_2 = 'data:image/jpeg;base64,c2hvdDI='

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('versionPicture', () => {
  it('opens on the stored picture and stays a raw object (src is still a ref)', () => {
    const picture = versionPicture({ stored: STORED, version: 2 })
    expect(isRef(picture.src)).toBe(true)
    expect(picture.src.value).toBe(STORED)
    expect(picture.version).toBe(2)
    expect(picture.pending.value).toBe(false)
    expect(picture.canRetake).toBe(false)
  })

  it('upgrades stored → uploaded → capture, and a late upload never paints over a capture', async () => {
    const hosted = deferred<string | null>()
    const shot = deferred<string | null>()
    const picture = versionPicture({
      stored: STORED,
      hosted: () => hosted.promise,
      capture: () => shot.promise,
      autoCapture: 'always'
    })
    expect(picture.pending.value).toBe(true)

    shot.resolve(SHOT_1)
    await vi.waitFor(() => expect(picture.src.value).toBe(SHOT_1))

    hosted.resolve(HOSTED)
    expect(await picture.settled()).toBe(SHOT_1)
    expect(picture.pending.value).toBe(false)
  })

  it('keeps the best picture it has when a step fails', async () => {
    const picture = versionPicture({
      stored: STORED,
      hosted: () => Promise.resolve(HOSTED),
      capture: () => Promise.reject(new Error('never capturable')),
      autoCapture: 'always'
    })
    expect(await picture.settled()).toBe(HOSTED)
  })

  it('lets the latest Retake win over an earlier capture that lands after it', async () => {
    const first = deferred<string | null>()
    const second = deferred<string | null>()
    const shots = [first, second]
    const picture = versionPicture({ capture: () => shots.shift()!.promise, autoCapture: 'always' })

    picture.retake()
    second.resolve(SHOT_2)
    first.resolve(SHOT_1)

    expect(await picture.settled()).toBe(SHOT_2)
  })

  it('hands a Retake that lands to onRetake, never an automatic capture or an overtaken Retake', async () => {
    const auto = deferred<string | null>()
    const first = deferred<string | null>()
    const second = deferred<string | null>()
    const shots = [auto, first, second]
    const onRetake = vi.fn()
    const picture = versionPicture({ capture: () => shots.shift()!.promise, autoCapture: 'always', onRetake })

    auto.resolve(SHOT_1)
    await vi.waitFor(() => expect(picture.src.value).toBe(SHOT_1))
    expect(onRetake).not.toHaveBeenCalled()

    picture.retake()
    picture.retake()
    first.resolve(SHOT_1)
    second.resolve(SHOT_2)
    expect(await picture.settled()).toBe(SHOT_2)
    expect(onRetake).toHaveBeenCalledTimes(1)
    expect(onRetake).toHaveBeenCalledWith(SHOT_2)
  })

  it('does not hand over a Retake that came back empty', async () => {
    const onRetake = vi.fn()
    const picture = versionPicture({ stored: STORED, capture: async () => null, onRetake })
    picture.retake()
    expect(await picture.settled()).toBe(STORED)
    expect(onRetake).not.toHaveBeenCalled()
  })

  it('captures off-screen only when neither a stored nor an uploaded picture exists', async () => {
    const capture = vi.fn(async () => SHOT_1)

    const withStored = versionPicture({ stored: STORED, hosted: async () => null, capture, autoCapture: 'when-missing' })
    expect(await withStored.settled()).toBe(STORED)
    const withUpload = versionPicture({ hosted: async () => HOSTED, capture, autoCapture: 'when-missing' })
    expect(await withUpload.settled()).toBe(HOSTED)
    expect(capture).not.toHaveBeenCalled()

    const withNothing = versionPicture({ hosted: async () => null, capture, autoCapture: 'when-missing' })
    expect(await withNothing.settled()).toBe(SHOT_1)
    expect(capture).toHaveBeenCalledTimes(1)
  })

  it('never offers a picture the publish boundary would drop', async () => {
    const tooBig = `data:image/jpeg;base64,${'A'.repeat(200_001)}`
    const picture = versionPicture({
      stored: 'https://elsewhere.example/a.jpg',
      capture: async () => tooBig,
      autoCapture: 'always'
    })
    expect(picture.src.value).toBeNull()
    expect(await picture.settled()).toBeNull()
  })
})

describe('loadHostedPicture', () => {
  it('reads an uploaded picture into a data URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
      status: 200,
      headers: { 'content-type': 'image/jpeg' }
    })))
    expect(await loadHostedPicture('https://cdn.example/a.jpg')).toBe('data:image/jpeg;base64,/9j/')
  })

  it('answers null for a version nobody rendered, or anything that is not an image', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('missing', { status: 404 })))
    expect(await loadHostedPicture('https://cdn.example/a.jpg')).toBeNull()

    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } })))
    expect(await loadHostedPicture('https://cdn.example/a.jpg')).toBeNull()
  })

  it('gives up on a slow read', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })))
    expect(await loadHostedPicture('https://cdn.example/a.jpg', 10)).toBeNull()
  })
})
