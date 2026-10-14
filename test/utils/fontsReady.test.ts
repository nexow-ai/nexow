import { afterEach, describe, expect, it, vi } from 'vitest'
import { __resetFontsReady, whenFontsReady } from '~/utils/fontsReady'

// Reading `document.fonts.ready` forces style and layout, so the app must read it ONCE
// per page however many components subscribe.
describe('whenFontsReady', () => {
  afterEach(() => {
    __resetFontsReady()
    vi.restoreAllMocks()
  })

  it('reads document.fonts.ready once and shares the promise', async () => {
    const ready = Promise.resolve({} as FontFaceSet)
    const get = vi.fn(() => ready)
    Object.defineProperty(document, 'fonts', { configurable: true, value: { get ready() { return get() } } })
    const a = whenFontsReady()
    const b = whenFontsReady()
    expect(a).toBe(b)
    expect(get).toHaveBeenCalledTimes(1)
    await expect(a).resolves.toBeUndefined()
  })

  it('resolves at once where there is no font API', async () => {
    Object.defineProperty(document, 'fonts', { configurable: true, value: undefined })
    delete (document as any).fonts
    await expect(whenFontsReady()).resolves.toBeUndefined()
  })
})
