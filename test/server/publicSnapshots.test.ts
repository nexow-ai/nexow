// @vitest-environment node
//
// The two anonymous endpoints — `server/api/public-post/[id].get.ts` and
// `server/api/public-profile/[username].get.ts`.
//
// These are the only routes that serve profile content to someone who is not signed
// in, and they run on the SERVICE ROLE, which bypasses RLS entirely. Every other read
// path in the app is protected by a policy; here the `.eq('visibility', 'public')`
// filters in the handler ARE the privacy boundary. Drop one and the SSR'd page — the
// one search engines index — starts serving followers-only and private posts to the
// whole internet.
//
// So what this file asserts is mostly negative space: given a profile whose rows span
// every visibility tier, exactly the public ones come back, and the widget artifacts
// that do come back have been through the sanitizer that strips build prompts and
// non-active versions.
//
// The in-memory client models the subset of PostgREST these two handlers use
// (eq/in/order/limit/maybeSingle), so ordering and the media/board joins are exercised
// rather than stubbed.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

type Row = Record<string, any>

const tables = vi.hoisted(() => ({
  data: {
    profiles: [] as Row[],
    profile_posts: [] as Row[],
    profile_post_media: [] as Row[],
    profile_boards: [] as Row[],
    profile_board_items: [] as Row[],
    shared_screens: [] as Row[]
  },
  /** Table name whose SELECT should answer with a PostgREST error. */
  failOn: null as string | null
}))

const params = vi.hoisted(() => ({ value: {} as Record<string, string> }))

vi.mock('#supabase/server', () => ({
  serverSupabaseServiceRole: () => ({
    from(table: string) {
      const rowsOf = () => (tables.data as Record<string, Row[]>)[table] ?? []
      const eqs: [string, unknown][] = []
      const ins: [string, unknown[]][] = []
      const sorts: { col: string, asc: boolean }[] = []
      let limitN: number | null = null

      const run = () => {
        if (tables.failOn === table) return { data: null, error: { message: `${table} failed` } }
        let out = rowsOf().filter((r) =>
          eqs.every(([c, v]) => r[c] === v) && ins.every(([c, list]) => list.includes(r[c]))
        )
        for (const { col, asc } of [...sorts].reverse()) {
          out = [...out].sort((a, b) => {
            const av = a[col] ?? null
            const bv = b[col] ?? null
            if (av === bv) return 0
            if (av === null) return 1 // nullsFirst:false / nulls last
            if (bv === null) return -1
            return (av < bv ? -1 : 1) * (asc ? 1 : -1)
          })
        }
        if (limitN != null) out = out.slice(0, limitN)
        return { data: out, error: null }
      }

      const builder = {
        select() { return builder },
        eq(col: string, v: unknown) { eqs.push([col, v]); return builder },
        in(col: string, list: unknown[]) { ins.push([col, list]); return builder },
        order(col: string, opts?: { ascending?: boolean }) {
          sorts.push({ col, asc: opts?.ascending !== false })
          return builder
        },
        limit(n: number) { limitN = n; return builder },
        async maybeSingle() {
          const { data, error } = run()
          return { data: error ? null : (data?.[0] ?? null), error }
        },
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          return Promise.resolve(run()).then(resolve, reject)
        }
      }
      return builder
    }
  })
}))

// ---- Nitro auto-import shims ---------------------------------------------------

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getRouterParam = (_event: unknown, name: string) => params.value[name]
  // Both handlers call the real sanitizer via a Nitro auto-import.
  const { sanitizePostArtifact } = await import('~~/server/utils/communityArtifact')
  g.sanitizePostArtifact = sanitizePostArtifact
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

type Handler = (event: unknown) => Promise<any>
let publicPost: Handler
let publicProfile: Handler
let publicScreen: Handler

beforeAll(async () => {
  publicPost = (await import('~~/server/api/public-post/[id].get')).default as unknown as Handler
  publicProfile = (await import('~~/server/api/public-profile/[username].get')).default as unknown as Handler
  publicScreen = (await import('~~/server/api/public-screen/[username]/[slug].get')).default as unknown as Handler
})

const event = () => ({}) as unknown

const POST_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

/** A widget artifact carrying exactly what must NOT reach an anonymous reader. */
const WIDGET_ARTIFACT = {
  kind: 'widget',
  title: 'BTC ticker',
  activeVersionId: 'v2',
  versions: [
    { id: 'v1', code: 'OLD CODE', createdAt: 1, prompt: 'my private first prompt' },
    { id: 'v2', code: 'ACTIVE CODE', createdAt: 2, prompt: 'my private second prompt' }
  ]
}

beforeEach(() => {
  tables.data = {
    profiles: [{ id: 'p1', username: 'ada', storage_mode: 'local' }],
    profile_posts: [],
    profile_post_media: [],
    profile_boards: [],
    profile_board_items: [],
    shared_screens: []
  }
  tables.failOn = null
  params.value = {}
})


describe('GET /api/public-post/[id]', () => {
  beforeEach(() => {
    params.value = { id: POST_ID }
  })

  it('serves a public post with its author and media in position order', async () => {
    tables.data.profile_posts = [{ id: POST_ID, profile_id: 'p1', visibility: 'public', kind: 'text', artifact: null }]
    tables.data.profile_post_media = [
      { id: 'm2', post_id: POST_ID, position: 2, url: 'b.png' },
      { id: 'm1', post_id: POST_ID, position: 1, url: 'a.png' }
    ]

    const res = await publicPost(event())
    expect(res.post.id).toBe(POST_ID)
    expect(res.author.username).toBe('ada')
    expect(res.post.media.map((m: Row) => m.id)).toEqual(['m1', 'm2'])
  })

  // This route hydrates its author with the SERVICE ROLE and a `select('*')`, so
  // every column of `profiles` ships from here unless something blanks it. Nothing
  // did: public-profile scrubbed the marketplace columns and this one returned the
  // row untouched, which made an anonymous GET the easiest way to read any seller's
  // payout wallet — no key, no session. Both routes now share `scrubPublicProfile`.
  it('never ships the author\'s payout wallet or seller terms', async () => {
    tables.data.profile_posts = [{ id: POST_ID, profile_id: 'p1', visibility: 'public', kind: 'text', artifact: null }]
    tables.data.profiles = [{
      id: 'p1',
      username: 'ada',
      storage_mode: 'cloud',
      payout_wallet: 'So11111111111111111111111111111111111111112',
      marketplace_terms_wallet: 'So11111111111111111111111111111111111111112',
      marketplace_terms_signature: 'sig-abc',
      marketplace_terms_signed_at: '2026-01-01',
      marketplace_terms_version: 3
    }]

    const res = await publicPost(event())

    expect(res.author.payout_wallet).toBeNull()
    expect(res.author.marketplace_terms_wallet).toBeNull()
    expect(res.author.marketplace_terms_signature).toBeNull()
    expect(res.author.marketplace_terms_signed_at).toBeNull()
    expect(res.author.marketplace_terms_version).toBeNull()
    // The whole payload, because this JSON is also baked into SSR'd HTML.
    expect(JSON.stringify(res)).not.toContain('So1111111')
    expect(JSON.stringify(res)).not.toContain('sig-abc')
  })

  it('honours show_country_on_posts on the author too', async () => {
    tables.data.profile_posts = [{ id: POST_ID, profile_id: 'p1', visibility: 'public', kind: 'text', artifact: null }]
    tables.data.profiles = [{ id: 'p1', username: 'ada', storage_mode: 'cloud', country_code: 'CH', show_country_on_posts: false }]

    const res = await publicPost(event())
    expect(res.author.country_code).toBeNull()
    expect(JSON.stringify(res)).not.toContain('CH')
  })

  it('does NOT serve a post that is not public, whatever its tier', async () => {
    for (const visibility of ['followers', 'friends', 'private', 'unlisted']) {
      tables.data.profile_posts = [{ id: POST_ID, profile_id: 'p1', visibility, kind: 'text', artifact: null }]
      const res = await publicPost(event())
      // Indistinguishable from "no such post" — it does not leak that one exists.
      expect(res, visibility).toEqual({ post: null, author: null })
    }
  })

  it('strips build prompts and non-active versions from a widget artifact', async () => {
    tables.data.profile_posts = [
      { id: POST_ID, profile_id: 'p1', visibility: 'public', kind: 'widget', artifact: WIDGET_ARTIFACT }
    ]

    const res = await publicPost(event())
    const artifact = res.post.artifact

    expect(artifact.versions).toHaveLength(1)
    expect(artifact.versions[0].id).toBe('v2')
    expect(artifact.versions[0].prompt).toBe('')
    expect(JSON.stringify(artifact)).not.toContain('my private first prompt')
    expect(JSON.stringify(artifact)).not.toContain('my private second prompt')
    expect(JSON.stringify(artifact)).not.toContain('OLD CODE')
  })

  it('404s anything that is not a uuid, without querying', async () => {
    for (const id of ['', 'not-a-uuid', '../../etc/passwd', "' OR 1=1--"]) {
      params.value = { id }
      await expect(publicPost(event()), id).rejects.toMatchObject({ statusCode: 404 })
    }
  })

  it('accepts an upper-case uuid by normalising it', async () => {
    tables.data.profile_posts = [{ id: POST_ID, profile_id: 'p1', visibility: 'public', kind: 'text', artifact: null }]
    params.value = { id: POST_ID.toUpperCase() }
    const res = await publicPost(event())
    expect(res.post.id).toBe(POST_ID)
  })

  it('500s a lookup failure rather than reporting "no such post"', async () => {
    tables.failOn = 'profile_posts'
    await expect(publicPost(event())).rejects.toMatchObject({ statusCode: 500 })
  })

  it('500s when the author or media hydrate fails, rather than serving a half post', async () => {
    tables.data.profile_posts = [{ id: POST_ID, profile_id: 'p1', visibility: 'public', kind: 'text', artifact: null }]
    for (const table of ['profiles', 'profile_post_media']) {
      tables.failOn = table
      await expect(publicPost(event()), table).rejects.toMatchObject({ statusCode: 500 })
    }
  })
})

// The third service-role snapshot, and the one that had no tests at all. It
// normalized `storage_mode` and shipped everything else, so a published dashboard
// page carried its owner's marketplace identity to anyone who opened it.
describe('GET /api/public-screen/[username]/[slug]', () => {
  beforeEach(() => {
    params.value = { username: 'ada', slug: 'markets' }
    tables.data.shared_screens = [
      { id: 's1', profile_id: 'p1', slug: 'markets', title: 'Markets', payload: {}, widget_meta: {} }
    ]
  })

  it('never ships the owner\'s payout wallet or seller terms', async () => {
    tables.data.profiles = [{
      id: 'p1',
      username: 'ada',
      storage_mode: 'cloud',
      payout_wallet: 'So11111111111111111111111111111111111111112',
      marketplace_terms_wallet: 'So11111111111111111111111111111111111111112',
      marketplace_terms_signature: 'sig-abc',
      marketplace_terms_signed_at: '2026-01-01',
      marketplace_terms_version: 3
    }]

    const res = await publicScreen(event())

    expect(res.profile.payout_wallet).toBeNull()
    expect(res.profile.marketplace_terms_signature).toBeNull()
    expect(JSON.stringify(res)).not.toContain('So1111111')
    expect(JSON.stringify(res)).not.toContain('sig-abc')
  })

  it('still normalises the internal storage mode', async () => {
    tables.data.profiles = [{ id: 'p1', username: 'ada', storage_mode: 'local' }]
    const res = await publicScreen(event())
    expect(res.profile.storage_mode).toBe('cloud')
  })

  it('honours show_country_on_posts', async () => {
    tables.data.profiles = [{ id: 'p1', username: 'ada', storage_mode: 'cloud', country_code: 'CH', show_country_on_posts: false }]
    const res = await publicScreen(event())
    expect(res.profile.country_code).toBeNull()
  })
})

describe('GET /api/public-profile/[username]', () => {
  beforeEach(() => {
    params.value = { username: 'ada' }
  })

  it('ships only the public posts and public boards', async () => {
    tables.data.profile_posts = [
      { id: 'post-pub', profile_id: 'p1', visibility: 'public', kind: 'text', artifact: null, pinned_at: null, created_at: '2026-01-02' },
      { id: 'post-followers', profile_id: 'p1', visibility: 'followers', kind: 'text', artifact: null, pinned_at: null, created_at: '2026-01-03' },
      { id: 'post-private', profile_id: 'p1', visibility: 'private', kind: 'text', artifact: null, pinned_at: null, created_at: '2026-01-04' }
    ]
    tables.data.profile_boards = [
      { id: 'b-pub', profile_id: 'p1', visibility: 'public', is_featured: false, position: 1, created_at: '2026-01-01' },
      { id: 'b-private', profile_id: 'p1', visibility: 'private', is_featured: false, position: 2, created_at: '2026-01-01' }
    ]

    const res = await publicProfile(event())

    expect(res.posts.map((p: Row) => p.id)).toEqual(['post-pub'])
    expect(res.boards.map((b: Row) => b.board.id)).toEqual(['b-pub'])
    expect(JSON.stringify(res)).not.toContain('post-private')
    expect(JSON.stringify(res)).not.toContain('post-followers')
    expect(JSON.stringify(res)).not.toContain('b-private')
  })

  it('never ships the account\'s internal storage mode', async () => {
    tables.data.profiles = [{ id: 'p1', username: 'ada', storage_mode: 'local' }]
    const res = await publicProfile(event())
    // Normalised on the way out — a private-mode account is not advertised as one.
    expect(res.profile.storage_mode).toBe('cloud')
  })

  // `select('*')` on an ANONYMOUS endpoint: profiles' RLS grant is to
  // `authenticated`, so PostgREST would not answer these callers at all, and the
  // payload is also baked into the SSR'd /<username> HTML. The wallet columns are
  // account state, not profile content.
  it('never ships the payout wallet or the seller-terms signature', async () => {
    tables.data.profiles = [{
      id: 'p1',
      username: 'ada',
      storage_mode: 'cloud',
      payout_wallet: 'So11111111111111111111111111111111111111112',
      marketplace_terms_wallet: 'So11111111111111111111111111111111111111112',
      marketplace_terms_signature: 'sig-abc',
      marketplace_terms_signed_at: '2026-01-01',
      marketplace_terms_version: 3
    }]

    const res = await publicProfile(event())

    expect(res.profile.payout_wallet).toBeNull()
    expect(res.profile.marketplace_terms_wallet).toBeNull()
    expect(res.profile.marketplace_terms_signature).toBeNull()
    expect(res.profile.marketplace_terms_signed_at).toBeNull()
    expect(res.profile.marketplace_terms_version).toBeNull()
    // Nothing may reach the wire by another route either (SSR bakes this in).
    expect(JSON.stringify(res)).not.toContain('So1111111')
    expect(JSON.stringify(res)).not.toContain('sig-abc')
  })

  // "Don't show my country" has to be a privacy setting, not a rendering one:
  // every render site gated on the flag, but the raw value shipped regardless.
  it('honours show_country_on_posts for the country code itself', async () => {
    tables.data.profiles = [{ id: 'p1', username: 'ada', storage_mode: 'cloud', country_code: 'CH', show_country_on_posts: false }]
    const hidden = await publicProfile(event())
    expect(hidden.profile.country_code).toBeNull()
    expect(JSON.stringify(hidden)).not.toContain('CH')

    tables.data.profiles = [{ id: 'p1', username: 'ada', storage_mode: 'cloud', country_code: 'CH', show_country_on_posts: true }]
    const shown = await publicProfile(event())
    expect(shown.profile.country_code).toBe('CH')
  })

  it('orders pinned posts first, then newest', async () => {
    tables.data.profile_posts = [
      { id: 'old', profile_id: 'p1', visibility: 'public', kind: 'text', artifact: null, pinned_at: null, created_at: '2026-01-01' },
      { id: 'new', profile_id: 'p1', visibility: 'public', kind: 'text', artifact: null, pinned_at: null, created_at: '2026-01-09' },
      { id: 'pinned', profile_id: 'p1', visibility: 'public', kind: 'text', artifact: null, pinned_at: '2026-01-05', created_at: '2026-01-02' }
    ]
    const res = await publicProfile(event())
    expect(res.posts.map((p: Row) => p.id)).toEqual(['pinned', 'new', 'old'])
  })

  it('sanitizes widget artifacts on posts AND on board items', async () => {
    tables.data.profile_posts = [
      { id: 'post-w', profile_id: 'p1', visibility: 'public', kind: 'widget', artifact: WIDGET_ARTIFACT, pinned_at: null, created_at: '2026-01-01' }
    ]
    tables.data.profile_boards = [
      { id: 'b1', profile_id: 'p1', visibility: 'public', is_featured: false, position: 1, created_at: '2026-01-01' }
    ]
    tables.data.profile_board_items = [
      { id: 'i1', board_id: 'b1', kind: 'widget', artifact: WIDGET_ARTIFACT, position: 1, created_at: '2026-01-01' }
    ]

    const res = await publicProfile(event())
    const dump = JSON.stringify(res)
    expect(dump).not.toContain('my private first prompt')
    expect(dump).not.toContain('my private second prompt')
    expect(res.posts[0].artifact.versions).toHaveLength(1)
    expect(res.boards[0].items[0].artifact.versions).toHaveLength(1)
  })

  it('answers an empty snapshot for an unknown profile', async () => {
    tables.data.profiles = []
    const res = await publicProfile(event())
    expect(res).toEqual({ profile: null, posts: [], boards: [], counts: { posts: 0, followers: 0, following: 0 } })
  })

  it('404s a username that cannot be one, without querying', async () => {
    for (const username of ['', 'ab', 'x'.repeat(25), 'has spaces', 'Bad!Chars', '../admin']) {
      params.value = { username }
      await expect(publicProfile(event()), username).rejects.toMatchObject({ statusCode: 404 })
    }
  })

  it('accepts a leading @ and upper case', async () => {
    params.value = { username: '@ADA' }
    const res = await publicProfile(event())
    expect(res.profile.username).toBe('ada')
  })

  it('500s when any leg of the snapshot fails', async () => {
    // Every leg needs rows present, or the handler short-circuits before querying it.
    tables.data.profile_posts = [
      { id: 'p', profile_id: 'p1', visibility: 'public', kind: 'text', artifact: null, pinned_at: null, created_at: '2026-01-01' }
    ]
    tables.data.profile_boards = [
      { id: 'b1', profile_id: 'p1', visibility: 'public', is_featured: false, position: 1, created_at: '2026-01-01' }
    ]
    tables.data.profile_board_items = [
      { id: 'i1', board_id: 'b1', kind: 'link', artifact: null, position: 1, created_at: '2026-01-01' }
    ]
    for (const table of ['profiles', 'profile_posts', 'profile_post_media', 'profile_boards', 'profile_board_items']) {
      tables.failOn = table
      await expect(publicProfile(event()), table).rejects.toMatchObject({ statusCode: 500 })
    }
  })
})
