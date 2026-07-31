// useProfilePostSearch: the search box over one profile's posts.
//
// Three things make it trustworthy and each is invisible when broken. The
// sanitizer strips the ILIKE/PostgREST metacharacters — a stray `%` or `_` would
// otherwise reach the pattern and quietly match everything (and `,`/`(` breaks
// the request outright). The debounce means a typed word costs ONE query, not
// one per keystroke. And the sequence guard means the answer to "ap" can never
// land on top of the answer to "apple" — the classic search race that shows the
// wrong results with the right query in the box.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useProfilePostSearch } from '~/composables/account/useProfilePostSearch'

type Row = Record<string, unknown>

interface Deferred { promise: Promise<void>, resolve: () => void }

function deferred(): Deferred {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  return { promise, resolve }
}

const state = {
  posts: [] as Row[],
  media: [] as Row[],
  postsError: null as { message: string } | null,
  /** Gates consumed in call order; a gated query blocks until resolved. */
  gates: [] as Deferred[],
  postQueries: [] as Array<{ eq: unknown, ilike: string | null }>,
  mediaQueries: [] as Array<unknown[]>
}

function reset() {
  state.posts = []
  state.media = []
  state.postsError = null
  state.gates = []
  state.postQueries = []
  state.mediaQueries = []
}

function postsSelect() {
  const record = { eq: null as unknown, ilike: null as string | null }
  state.postQueries.push(record)
  const gate = state.gates.shift() ?? null

  async function result() {
    if (gate) await gate.promise
    if (state.postsError) return { data: null, error: state.postsError }
    return { data: state.posts, error: null }
  }
  const links: Record<string, unknown> = {
    eq: (_column: string, value: unknown) => { record.eq = value; return links },
    ilike: (_column: string, pattern: string) => { record.ilike = pattern; return links },
    order: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

function mediaSelect() {
  const links: Record<string, unknown> = {
    in: (_column: string, values: unknown[]) => { state.mediaQueries.push(values); return links },
    order: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: state.media, error: null }).then(...args)
  }
  return links
}

/** Chainable no-op: the app's own plugins read tables this file does not model. */
function stubChain() {
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    ilike: () => links,
    order: () => links,
    limit: () => links,
    maybeSingle: async () => ({ data: null, error: null }),
    single: async () => ({ data: null, error: null }),
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: [], error: null }).then(...args)
  }
  return links
}

const client = {
  from: (table: string) => ({
    select: () => {
      if (table === 'profile_post_media') return mediaSelect()
      if (table === 'profile_posts') return postsSelect()
      return stubChain()
    }
  }),
  rpc: async () => ({ data: null, error: null }),
  channel: () => {
    const ch: Record<string, unknown> = {
      on: () => ch,
      subscribe: () => ch,
      send: async () => 'ok',
      track: async () => 'ok',
      presenceState: () => ({}),
      unsubscribe: async () => 'ok'
    }
    return ch
  },
  removeChannel: async () => 'ok'
}

mockNuxtImport('useSupabaseClient', () => () => client)

function postRow(id: string, body: string): Row {
  return {
    id,
    profile_id: 'p1',
    body,
    kind: 'text',
    artifact: null,
    like_count: 0,
    comment_count: 0,
    install_count: 0,
    pinned_at: null,
    created_at: '2026-07-01T00:00:00.000Z',
    updated_at: '2026-07-01T00:00:00.000Z'
  }
}

function mediaRow(id: string, postId: string, position: number): Row {
  return {
    id,
    post_id: postId,
    profile_id: 'p1',
    url: `https://cdn.test/${id}`,
    storage_path: `p1/${postId}/${id}`,
    media_type: 'image',
    position,
    created_at: '2026-07-01T00:00:00.000Z'
  }
}

/** Drain the microtask queue — the search awaits two chained promises. */
async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

/** Let the query watcher run, then let the debounce fire and settle. */
async function typeAndSettle(set: () => void, ms = 300) {
  set()
  await nextTick()
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}

describe('useProfilePostSearch', () => {
  beforeEach(() => {
    reset()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('only becomes active once the sanitized query is long enough', async () => {
    const search = useProfilePostSearch(() => 'p1')
    expect(search.active.value).toBe(false)

    search.query.value = 'a'
    expect(search.active.value).toBe(false)
    // Metacharacters are stripped, so they cannot pad a query to the minimum.
    search.query.value = '%_'
    expect(search.active.value).toBe(false)
    search.query.value = 'ab'
    expect(search.active.value).toBe(true)

    // Leave no armed debounce behind for the next case to trip over.
    search.clear()
    await nextTick()
  })

  it('a short query clears results without ever querying', async () => {
    state.posts = [postRow('a', 'alpha')]
    const search = useProfilePostSearch(() => 'p1')
    await typeAndSettle(() => { search.query.value = 'alpha' })
    expect(search.results.value).toHaveLength(1)

    await typeAndSettle(() => { search.query.value = 'a' })
    expect(search.results.value).toEqual([])
    expect(search.loading.value).toBe(false)
    expect(state.postQueries).toHaveLength(1)
  })

  it('scopes to the profile, sends a sanitized ILIKE pattern and hydrates media', async () => {
    state.posts = [postRow('a', 'alpha'), postRow('b', 'beta')]
    state.media = [mediaRow('m1', 'a', 0), mediaRow('m2', 'a', 1)]

    const search = useProfilePostSearch(() => 'p1')
    await typeAndSettle(() => { search.query.value = '  al,pha(50%)  ' })

    expect(state.postQueries).toHaveLength(1)
    expect(state.postQueries[0]!.eq).toBe('p1')
    // Commas / parens / percent are gone; the collapsed words survive.
    expect(state.postQueries[0]!.ilike).toBe('%al pha 50%')
    expect(state.mediaQueries[0]).toEqual(['a', 'b'])
    expect(search.results.value.map((row) => row.id)).toEqual(['a', 'b'])
    expect(search.results.value[0]!.media.map((m) => m.id)).toEqual(['m1', 'm2'])
    expect(search.results.value[1]!.media).toEqual([])
    expect(search.loading.value).toBe(false)
  })

  it('debounces: a word typed a letter at a time costs one query', async () => {
    state.posts = [postRow('a', 'alpha')]
    const search = useProfilePostSearch(() => 'p1')

    for (const value of ['al', 'alp', 'alph', 'alpha']) {
      search.query.value = value
      await nextTick()
      await vi.advanceTimersByTimeAsync(100)
    }
    await vi.advanceTimersByTimeAsync(300)

    expect(state.postQueries).toHaveLength(1)
    expect(state.postQueries[0]!.ilike).toBe('%alpha%')
  })

  it('a slow earlier search cannot land on top of a newer one', async () => {
    const gate = deferred()
    state.gates = [gate]
    state.posts = [postRow('stale', 'ap')]

    const search = useProfilePostSearch(() => 'p1')
    await typeAndSettle(() => { search.query.value = 'ap' })
    expect(search.results.value).toEqual([])

    state.posts = [postRow('fresh', 'apple')]
    await typeAndSettle(() => { search.query.value = 'apple' })
    expect(search.results.value.map((row) => row.id)).toEqual(['fresh'])

    // The first query finally answers — with rows for a query nobody is showing.
    gate.resolve()
    await settle()
    expect(search.results.value.map((row) => row.id)).toEqual(['fresh'])
    expect(search.loading.value).toBe(false)
  })

  it('clearing the box empties the results', async () => {
    state.posts = [postRow('a', 'alpha')]
    const search = useProfilePostSearch(() => 'p1')
    await typeAndSettle(() => { search.query.value = 'alpha' })
    expect(search.results.value).toHaveLength(1)

    search.clear()
    await nextTick()
    expect(search.query.value).toBe('')
    expect(search.active.value).toBe(false)
    expect(search.results.value).toEqual([])
  })

  it('an error or an empty answer clears the results without a media round-trip', async () => {
    state.posts = [postRow('a', 'alpha')]
    const search = useProfilePostSearch(() => 'p1')
    await typeAndSettle(() => { search.query.value = 'alpha' })
    expect(search.results.value).toHaveLength(1)

    state.postsError = { message: 'boom' }
    await typeAndSettle(() => { search.query.value = 'alphas' })
    expect(search.results.value).toEqual([])
    expect(search.loading.value).toBe(false)
    expect(state.mediaQueries).toHaveLength(1)

    state.postsError = null
    state.posts = []
    await typeAndSettle(() => { search.query.value = 'nothing' })
    expect(search.results.value).toEqual([])
    expect(state.mediaQueries).toHaveLength(1)
  })

  it('searches nothing while no profile is resolved', async () => {
    let owner: string | null = null
    const search = useProfilePostSearch(() => owner)
    await typeAndSettle(() => { search.query.value = 'alpha' })
    expect(state.postQueries).toEqual([])
    // `loading` must not be left stuck on for a search that never started.
    expect(search.loading.value).toBe(false)

    owner = 'p1'
    state.posts = [postRow('a', 'alpha')]
    await typeAndSettle(() => { search.query.value = 'alphax' })
    expect(state.postQueries).toHaveLength(1)
  })
})
