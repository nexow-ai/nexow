// A picture worn as a tab icon: a connection logo token or an uploaded image kept as a
// small data URL. Icons also arrive from other people (installed screen bundles), so
// only a base64 PNG / JPEG / WebP under the cap may paint as a picture — anything else
// stays text. And an upload is cropped to its centred square and redrawn small.

import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  MAX_UPLOADED_ICON_CHARS,
  TAB_ICON_IMAGE_PX,
  imageFileToTabIcon,
  isUploadedTabIcon,
  tabIconImage
} from '~/utils/ui/tabIconImage'

const WEBP = 'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA='

describe('isUploadedTabIcon', () => {
  it('takes a base64 PNG, JPEG or WebP data URL', () => {
    expect(isUploadedTabIcon(WEBP)).toBe(true)
    expect(isUploadedTabIcon('data:image/png;base64,iVBORw0KGgo=')).toBe(true)
    expect(isUploadedTabIcon('data:image/jpeg;base64,/9j/4AAQ')).toBe(true)
  })

  it('refuses anything that could be more than a picture, or is not one', () => {
    expect(isUploadedTabIcon('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false)
    expect(isUploadedTabIcon('data:text/html;base64,PGgxPg==')).toBe(false)
    expect(isUploadedTabIcon('https://example.test/icon.png')).toBe(false)
    expect(isUploadedTabIcon('javascript:alert(1)')).toBe(false)
    expect(isUploadedTabIcon('data:image/png;base64,abc"onerror="x')).toBe(false)
    expect(isUploadedTabIcon('O')).toBe(false)
    expect(isUploadedTabIcon('🗼')).toBe(false)
    expect(isUploadedTabIcon(null)).toBe(false)
  })

  it('refuses one past the size cap — a stored icon must stay small', () => {
    const head = 'data:image/png;base64,'
    expect(isUploadedTabIcon(head + 'A'.repeat(MAX_UPLOADED_ICON_CHARS - head.length))).toBe(true)
    expect(isUploadedTabIcon(head + 'A'.repeat(MAX_UPLOADED_ICON_CHARS - head.length + 1))).toBe(false)
  })
})

describe('tabIconImage', () => {
  it('resolves a connection logo token to its bundled URL', () => {
    expect(tabIconImage('logo:oanda/oanda-icon.png')).toBeTruthy()
  })

  it('hands an uploaded picture back as-is', () => {
    expect(tabIconImage(WEBP)).toBe(WEBP)
  })

  it('leaves letters and emoji as text', () => {
    expect(tabIconImage('TR')).toBeNull()
    expect(tabIconImage('🗼')).toBeNull()
    expect(tabIconImage('')).toBeNull()
  })
})

describe('imageFileToTabIcon', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('refuses a file that is not an image', async () => {
    await expect(imageFileToTabIcon(new Blob(['x'], { type: 'text/plain' }))).rejects.toThrow()
  })

  it('crops the centred square and redraws it at the stored size', async () => {
    const close = vi.fn()
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 300, height: 100, close })))
    const drawImage = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      { drawImage, imageSmoothingEnabled: false, imageSmoothingQuality: 'low' } as unknown as CanvasRenderingContext2D
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(WEBP)

    const url = await imageFileToTabIcon(new Blob(['x'], { type: 'image/png' }))

    expect(url).toBe(WEBP)
    const px = TAB_ICON_IMAGE_PX
    // A 300×100 picture: the middle 100×100, scaled to px×px.
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 100, 0, 100, 100, 0, 0, px, px)
    expect(close).toHaveBeenCalled()
  })

  it('falls back to PNG where the browser cannot encode WebP', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 64, height: 64, close: vi.fn() })))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      { drawImage: vi.fn() } as unknown as CanvasRenderingContext2D
    )
    // A browser without a WebP encoder answers an image/webp request with a PNG.
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/png;base64,iVBORw0KGgo=')

    const url = await imageFileToTabIcon(new Blob(['x'], { type: 'image/jpeg' }))
    expect(url.startsWith('data:image/png')).toBe(true)
    expect(toDataURL).toHaveBeenCalledWith('image/png')
  })
})
