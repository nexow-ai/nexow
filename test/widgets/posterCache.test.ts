// @vitest-environment nuxt
import { beforeEach, describe, expect, it } from 'vitest'
import {
  readPosterCache,
  writePosterCache,
  dropPosterCache,
  clearPosterCache,
  clearPosterCacheFor,
  __resetPosterDb,
  POSTER_CACHE_MAX
} from '~/widgets/posterCache'

const A = 'account-a'
const B = 'account-b'

// test/setup.ts installs a fresh fake IndexedDB per case, so the module's cached
// handle has to be dropped or it keeps writing into the previous case's database.
beforeEach(() => {
  __resetPosterDb()
})

describe('the boot poster cache', () => {
  it('round-trips a preview', async () => {
    await writePosterCache(A, { w1: 'data:image/jpeg;base64,AAA' })
    expect(await readPosterCache(A)).toEqual({ w1: 'data:image/jpeg;base64,AAA' })
  })

  it('overwrites a preview that changed and leaves the others alone', async () => {
    await writePosterCache(A, { w1: 'one', w2: 'two' })
    await writePosterCache(A, { w1: 'one-b' })
    expect(await readPosterCache(A)).toEqual({ w1: 'one-b', w2: 'two' })
  })

  it('forgets one preview', async () => {
    await writePosterCache(A, { w1: 'one', w2: 'two' })
    await dropPosterCache(A, 'w1')
    expect(await readPosterCache(A)).toEqual({ w2: 'two' })
  })

  it('forgets everything', async () => {
    await writePosterCache(A, { w1: 'one', w2: 'two' })
    await clearPosterCache()
    expect(await readPosterCache(A)).toEqual({})
  })

  // Two accounts on one browser: neither reads the other's stills, and removing one
  // from the device takes exactly its own rows.
  it('keeps accounts apart, including under the same widget id', async () => {
    await writePosterCache(A, { shared: 'a-still' })
    await writePosterCache(B, { shared: 'b-still' })
    expect(await readPosterCache(A)).toEqual({ shared: 'a-still' })
    expect(await readPosterCache(B)).toEqual({ shared: 'b-still' })
  })

  it('removes one account from the device without touching the other', async () => {
    await writePosterCache(A, { w1: 'a1', w2: 'a2' })
    await writePosterCache(B, { w9: 'b9' })
    await clearPosterCacheFor(A)
    expect(await readPosterCache(A)).toEqual({})
    expect(await readPosterCache(B)).toEqual({ w9: 'b9' })
  })

  it('answers nothing without an account', async () => {
    await writePosterCache('', { w1: 'one' })
    expect(await readPosterCache('')).toEqual({})
  })

  // Previews are base64 JPEGs and an account's set of them (widgets AND library
  // entries) has no ceiling, so the device copy is bounded and drops the oldest.
  it('evicts oldest-first once it is over the cap', async () => {
    const first: Record<string, string> = {}
    for (let i = 0; i < POSTER_CACHE_MAX; i++) first[`old${i}`] = `p${i}`
    await writePosterCache(A, first)
    // A second write is stamped later, so the first batch is the older one.
    await writePosterCache(A, { fresh: 'p-new' })

    const kept = await readPosterCache(A)
    expect(Object.keys(kept)).toHaveLength(POSTER_CACHE_MAX)
    expect(kept.fresh).toBe('p-new')
  })

  // Every row here is a copy of something the account already owns, so nothing this
  // module does may ever surface as an error the user sees.
  it('answers "none" rather than throwing when there is no IndexedDB', async () => {
    const real = globalThis.indexedDB
    try {
      // @ts-expect-error — deliberately removing the API the module depends on.
      delete globalThis.indexedDB
      __resetPosterDb()
      expect(await readPosterCache(A)).toEqual({})
      await expect(writePosterCache(A, { w1: 'one' })).resolves.toBeUndefined()
      await expect(dropPosterCache(A, 'w1')).resolves.toBeUndefined()
    } finally {
      globalThis.indexedDB = real
      __resetPosterDb()
    }
  })
})
