// @vitest-environment nuxt
import { beforeEach, describe, expect, it } from 'vitest'
import {
  readPosterCache,
  writePosterCache,
  dropPosterCache,
  clearPosterCache,
  __resetPosterDb,
  POSTER_CACHE_MAX
} from '~/widgets/posterCache'

// test/setup.ts installs a fresh fake IndexedDB per case, so the module's cached
// handle has to be dropped or it keeps writing into the previous case's database.
beforeEach(() => {
  __resetPosterDb()
})

describe('the boot poster cache', () => {
  it('round-trips a preview', async () => {
    await writePosterCache({ w1: 'data:image/jpeg;base64,AAA' })
    expect(await readPosterCache()).toEqual({ w1: 'data:image/jpeg;base64,AAA' })
  })

  it('overwrites a preview that changed and leaves the others alone', async () => {
    await writePosterCache({ w1: 'one', w2: 'two' })
    await writePosterCache({ w1: 'one-b' })
    expect(await readPosterCache()).toEqual({ w1: 'one-b', w2: 'two' })
  })

  it('forgets one preview', async () => {
    await writePosterCache({ w1: 'one', w2: 'two' })
    await dropPosterCache('w1')
    expect(await readPosterCache()).toEqual({ w2: 'two' })
  })

  it('forgets everything', async () => {
    await writePosterCache({ w1: 'one', w2: 'two' })
    await clearPosterCache()
    expect(await readPosterCache()).toEqual({})
  })

  // Previews are base64 JPEGs and an account's set of them (widgets AND library
  // entries) has no ceiling, so the device copy is bounded and drops the oldest.
  it('evicts oldest-first once it is over the cap', async () => {
    const first: Record<string, string> = {}
    for (let i = 0; i < POSTER_CACHE_MAX; i++) first[`old${i}`] = `p${i}`
    await writePosterCache(first)
    // A second write is stamped later, so the first batch is the older one.
    await writePosterCache({ fresh: 'p-new' })

    const kept = await readPosterCache()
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
      expect(await readPosterCache()).toEqual({})
      await expect(writePosterCache({ w1: 'one' })).resolves.toBeUndefined()
      await expect(dropPosterCache('w1')).resolves.toBeUndefined()
    } finally {
      globalThis.indexedDB = real
      __resetPosterDb()
    }
  })
})
