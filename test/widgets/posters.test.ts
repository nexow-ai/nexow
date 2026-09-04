// @vitest-environment nuxt
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The device cache is faked so these cases are about the in-memory rules — what is
// shown, when it is written through, and what a switch forgets — not about IndexedDB
// (which test/widgets/posterCache.test.ts covers against the real fake-indexeddb).
const cache = vi.hoisted(() => ({
  rows: {} as Record<string, string>,
  read: vi.fn(),
  write: vi.fn(),
  drop: vi.fn(),
  clear: vi.fn()
}))

vi.mock('~/widgets/posterCache', () => ({
  readPosterCache: cache.read,
  writePosterCache: cache.write,
  dropPosterCache: cache.drop,
  clearPosterCache: cache.clear
}))

import {
  posterFor,
  primePosters,
  rememberPoster,
  forgetPoster,
  adoptPosters,
  resetPosters
} from '~/widgets/posters'

beforeEach(() => {
  resetPosters()
  cache.rows = {}
  cache.read.mockReset().mockImplementation(async () => ({ ...cache.rows }))
  cache.write.mockReset().mockResolvedValue(undefined)
  cache.drop.mockReset().mockResolvedValue(undefined)
  cache.clear.mockReset().mockResolvedValue(undefined)
})

describe('boot posters', () => {
  it('has nothing to show until it is primed', async () => {
    cache.rows = { w1: 'still-1' }
    expect(posterFor('w1')).toBeUndefined()
    await primePosters()
    expect(posterFor('w1')).toBe('still-1')
  })

  // Every widget box on the canvas asks; the read must happen once.
  it('reads the device once however many boxes ask', async () => {
    cache.rows = { w1: 'still-1' }
    await Promise.all([primePosters(), primePosters(), primePosters()])
    expect(cache.read).toHaveBeenCalledTimes(1)
  })

  // The prime is racing the canvas mount by design, so a preview captured or synced
  // while it was in flight is the fresher of the two and has to win.
  it('does not let a slow device read overwrite a preview learned meanwhile', async () => {
    let release: (v: Record<string, string>) => void = () => {}
    cache.read.mockImplementation(() => new Promise<Record<string, string>>((r) => { release = r }))
    const priming = primePosters()

    rememberPoster('w1', 'fresh')
    release({ w1: 'stale', w2: 'from-device' })
    await priming

    expect(posterFor('w1')).toBe('fresh')
    expect(posterFor('w2')).toBe('from-device')
  })

  it('shows a newly known preview and keeps it for the next boot', () => {
    rememberPoster('w1', 'still-1')
    expect(posterFor('w1')).toBe('still-1')
    expect(cache.write).toHaveBeenCalledWith({ w1: 'still-1' })
  })

  it('does not rewrite a preview it already holds', () => {
    rememberPoster('w1', 'still-1')
    cache.write.mockClear()
    rememberPoster('w1', 'still-1')
    expect(cache.write).not.toHaveBeenCalled()
  })

  it('forgets a deleted preview here and on the device', () => {
    rememberPoster('w1', 'still-1')
    forgetPoster('w1')
    expect(posterFor('w1')).toBeUndefined()
    expect(cache.drop).toHaveBeenCalledWith('w1')
  })

  // adoptPosters mirrors loadThumbnails, which REPLACES: a preview deleted on another
  // device has to stop being shown here too, not linger because this device saw it once.
  it('replaces the set when the account’s previews land', () => {
    rememberPoster('w1', 'still-1')
    adoptPosters({ w2: 'still-2' })
    expect(posterFor('w1')).toBeUndefined()
    expect(posterFor('w2')).toBe('still-2')
    expect(cache.write).toHaveBeenCalledWith({ w2: 'still-2' })
  })

  it('forgets the outgoing account and re-reads for the next one', async () => {
    cache.rows = { w1: 'still-1' }
    await primePosters()
    expect(posterFor('w1')).toBe('still-1')

    resetPosters()
    expect(posterFor('w1')).toBeUndefined()

    cache.rows = { w9: 'other-account' }
    await primePosters()
    expect(cache.read).toHaveBeenCalledTimes(2)
    expect(posterFor('w9')).toBe('other-account')
  })

  it('ignores an empty id or an empty image', () => {
    rememberPoster('', 'still')
    rememberPoster('w1', '')
    expect(cache.write).not.toHaveBeenCalled()
  })
})
