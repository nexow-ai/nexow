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

const session = vi.hoisted(() => ({ uid: vi.fn(() => 'acct-1' as string | null) }))
vi.mock('~/sync/session', () => ({ uid: session.uid }))

// Ids belonging to a live shared screen route through the collab seam; the poster
// cache has to sit under the same rule.
const collab = vi.hoisted(() => ({ ids: new Set<string>() }))
vi.mock('~/sync/collabRouting', () => ({
  widgetCollabId: (id: string) => (collab.ids.has(id) ? 'session-1' : null)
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
  collab.ids.clear()
  session.uid.mockReturnValue('acct-1')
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
    expect(cache.write).toHaveBeenCalledWith('acct-1', { w1: 'still-1' })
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
    expect(cache.drop).toHaveBeenCalledWith('acct-1', 'w1')
  })

  // adoptPosters mirrors loadThumbnails, which REPLACES: a preview deleted on another
  // device has to stop being shown here too, not linger because this device saw it once.
  it('replaces the set when the account’s previews land', () => {
    rememberPoster('w1', 'still-1')
    adoptPosters({ w2: 'still-2' })
    expect(posterFor('w1')).toBeUndefined()
    expect(posterFor('w2')).toBe('still-2')
  })

  // The account's preview set is unbounded and mostly library entries no box ever
  // paints. Caching all of it would blow the cap every boot and evict an arbitrary
  // slice; what a box actually asked for is the signal that keeps the set stable.
  it('caches only previews a box asked about, or that the device already had', () => {
    posterFor('on-canvas')
    adoptPosters({ 'on-canvas': 'a', 'library-entry': 'b' })
    expect(cache.write).toHaveBeenCalledWith('acct-1', { 'on-canvas': 'a' })
  })

  it('refreshes a preview the device already holds without being asked', async () => {
    cache.rows = { w1: 'old' }
    await primePosters()
    cache.write.mockClear()
    adoptPosters({ w1: 'new' })
    expect(cache.write).toHaveBeenCalledWith('acct-1', { w1: 'new' })
  })

  // Re-writing rows that did not change is what made a large account churn megabytes
  // in and out of the cache on every boot.
  it('writes nothing when the account’s previews are unchanged', async () => {
    cache.rows = { w1: 'same' }
    await primePosters()
    cache.write.mockClear()
    adoptPosters({ w1: 'same' })
    expect(cache.write).toHaveBeenCalledWith('acct-1', {})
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

  // whenDeferredHydrated() resolves even when the pull it waited on gave up, so an
  // empty set means "we could not reach them" just as often as "there are none".
  it('does not let a failed pull blank the posters or the device copy', async () => {
    cache.rows = { w1: 'still-1' }
    await primePosters()
    adoptPosters({})
    expect(posterFor('w1')).toBe('still-1')
    expect(cache.write).not.toHaveBeenCalled()
  })

  // A guest's runtime backfills a preview for the HOST's widget like any other; the
  // cache must not become the one durable on-device trace of someone else's screen.
  it('shows a shared-screen still but never writes it to the device', () => {
    collab.ids.add('host-widget')
    rememberPoster('host-widget', 'host-still')
    expect(posterFor('host-widget')).toBe('host-still')
    expect(cache.write).not.toHaveBeenCalled()
  })

  it('keeps shared-screen stills out of a wholesale adopt too', () => {
    collab.ids.add('host-widget')
    posterFor('host-widget')
    posterFor('mine')
    cache.write.mockClear()
    adoptPosters({ 'host-widget': 'host-still', mine: 'my-still' })
    expect(posterFor('host-widget')).toBe('host-still')
    expect(cache.write).toHaveBeenCalledWith('acct-1', { mine: 'my-still' })
  })

  // Screen pictures share the preview store, but no widget box boots behind one: a
  // device copy would only take a slot a widget's poster needs.
  it('never writes a screen picture to the device', () => {
    rememberPoster('screen:d1', 'screen-still')
    rememberPoster('screen-lib:e1', 'saved-still')
    expect(cache.write).not.toHaveBeenCalled()

    posterFor('mine')
    adoptPosters({ 'screen:d1': 'screen-still', mine: 'my-still' })
    expect(cache.write).toHaveBeenCalledWith('acct-1', { mine: 'my-still' })
  })

  it('writes nothing while signed out', () => {
    session.uid.mockReturnValue(null)
    rememberPoster('w1', 'still-1')
    expect(posterFor('w1')).toBe('still-1')
    expect(cache.write).not.toHaveBeenCalled()
  })

  // A switch must not serve the outgoing account's stills to the incoming one.
  it('re-reads under the new account after a switch', async () => {
    cache.rows = { w1: 'a-still' }
    await primePosters()
    expect(cache.read).toHaveBeenCalledWith('acct-1')

    resetPosters()
    session.uid.mockReturnValue('acct-2')
    cache.rows = { w9: 'b-still' }
    await primePosters()
    expect(cache.read).toHaveBeenLastCalledWith('acct-2')
    expect(posterFor('w1')).toBeUndefined()
    expect(posterFor('w9')).toBe('b-still')
  })
})
