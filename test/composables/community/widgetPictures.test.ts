// Where a widget card's picture comes from before its live sandbox is up:
// payload thumbnail, the version's hosted picture, then this device's own capture.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  __resetWidgetPictures,
  hostedWidgetPictureUrl,
  immediateWidgetPicture,
  markHostedPictureMissing,
  readCachedWidgetPicture,
  storeCachedWidgetPicture,
  widgetPictureKey
} from '~/composables/community/widgetPictures'
import type { WidgetArtifact } from '~/types/profileFeed'

const COMMIT = 'abcdef12-18c2f3a4b5'
const publicUrl = (bucket: string, path: string) => `https://cdn.test/${bucket}/${path}`

function artifact(over: Partial<WidgetArtifact> = {}): WidgetArtifact {
  return {
    kind: 'widget',
    title: 'Ticker',
    versions: [{ id: 'v1', prompt: 'p', code: 'x', createdAt: 1 }],
    activeVersionId: 'v1',
    ...over
  }
}

beforeEach(() => {
  __resetWidgetPictures()
  // Node's URL.createObjectURL only takes Node's own Blob. When this file shares a
  // worker with another Nuxt-environment file, the Blob it gets is the DOM shim's and
  // the real call throws (swallowed: "no picture"). What is under test is the cache,
  // not object URLs, so give it a stand-in.
  let n = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test/${++n}`)
})

afterEach(() => vi.restoreAllMocks())

describe('widgetPictures', () => {
  it('keys a picture on the post and the exact version it runs', () => {
    expect(widgetPictureKey('p1', { id: 'v1', createdAt: 5 })).toBe('p1:v1:5')
    expect(widgetPictureKey('p1', { id: 'v2', createdAt: 5 })).not.toBe('p1:v1:5')
    expect(widgetPictureKey('p1', null)).toBeNull()
    expect(widgetPictureKey('', { id: 'v1', createdAt: 5 })).toBeNull()
  })

  it('computes the hosted picture of a stamped version, and forgets one that 404ed', () => {
    const version = { provenance: { authorId: '0f1e2d3c-4b5a-6978-8a9b-acbdcedf0011', commitId: COMMIT } }
    const url = hostedWidgetPictureUrl(version as never, publicUrl)
    expect(url).toMatch(/^https:\/\/cdn\.test\//)
    markHostedPictureMissing(url!)
    expect(hostedWidgetPictureUrl(version as never, publicUrl)).toBeNull()
  })

  it('has no hosted picture for a version without author or commit', () => {
    expect(hostedWidgetPictureUrl({ provenance: undefined } as never, publicUrl)).toBeNull()
    expect(hostedWidgetPictureUrl({ provenance: { authorId: 'a', commitId: 'nope' } } as never, publicUrl)).toBeNull()
  })

  it('prefers the payload thumbnail on the first frame', () => {
    expect(immediateWidgetPicture(artifact({ thumbnail: 'data:image/png;base64,x' }), 'k')).toBe('data:image/png;base64,x')
    expect(immediateWidgetPicture(artifact(), 'k')).toBeNull()
  })

  it('remembers a capture for the next time the card shows', async () => {
    const key = 'p1:v1:1'
    expect(await readCachedWidgetPicture(key)).toBeNull()
    await storeCachedWidgetPicture(key, 'data:image/png;base64,iVBORw0KGgo=')
    const url = await readCachedWidgetPicture(key)
    expect(url).toBeTruthy()
    // ...and it is there synchronously from then on, for the first frame.
    expect(immediateWidgetPicture(artifact(), key)).toBe(url)
  })

  it('ignores anything that is not an image capture', async () => {
    await storeCachedWidgetPicture('p2:v1:1', 'javascript:alert(1)')
    expect(await readCachedWidgetPicture('p2:v1:1')).toBeNull()
  })
})
