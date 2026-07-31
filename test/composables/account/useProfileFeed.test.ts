// useProfileFeed: the data layer behind the public /<username> page.
//
// What is worth protecting here is not the shape of the queries but the seams
// where the page silently goes wrong: the handle normalisation (@Ada → ada, or
// the profile is "not found"), the post+media join and its two sort orders
// (pinned first, then newest; media by position), the composer's refusal rules
// and the storage paths it writes under, and the realtime reconciliation — a
// DELETE has to drop the row locally because reloadPost can never find it again.
// Each of those fails quietly: the UI still renders, just with the wrong thing.

import { describe, it, expect, beforeEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useProfileFeed } from '~/composables/account/useProfileFeed'
import type { ProfileFeedPost, PublicProfile } from '~/types/profileFeed'

type Row = Record<string, unknown>
type Payload = Record<string, unknown>

const state = {
  rows: {} as Record<string, Row[]>,
  selectError: {} as Record<string, { message: string } | null>,
  writeError: {} as Record<string, { message: string } | null>,
  uploadError: null as { message: string } | null,
  rpcError: null as { message: string } | null,
  rpcCalls: [] as Array<{ fn: string, args: unknown }>,
  filters: [] as Array<{ table: string, column: string, value: unknown }>,
  inserts: [] as Array<{ table: string, values: unknown }>,
  deletes: [] as string[],
  uploads: [] as Array<{ path: string, contentType: string | undefined }>,
  removed: [] as string[][],
  channels: [] as string[],
  bindings: [] as Array<{ opts: Record<string, unknown>, cb: (payload: Payload) => void }>,
  subscribeCb: null as ((status: string) => void) | null,
  removals: 0,
  seq: 0
}

/**
 * The Nuxt app's own plugins (bots, agent deployments, …) run in this
 * environment and reach for the SAME mocked client, so anything recorded
 * unconditionally would mix their tables and channels into these assertions.
 * Every recorder below is therefore scoped to the surface under test.
 */
const OUR_TABLES = ['profiles', 'profile_posts', 'profile_post_media']
const isOurChannel = (topic: string) => topic.startsWith('profile-feed:')

function reset() {
  state.rows = {}
  state.selectError = {}
  state.writeError = {}
  state.uploadError = null
  state.rpcError = null
  state.rpcCalls = []
  state.filters = []
  state.inserts = []
  state.deletes = []
  state.uploads = []
  state.removed = []
  state.channels = []
  state.bindings = []
  state.subscribeCb = null
  state.removals = 0
  state.seq = 0
}

/** Chainable no-op for any table this file does not model. */
function stubChain() {
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    order: () => links,
    limit: () => links,
    maybeSingle: async () => ({ data: null, error: null }),
    single: async () => ({ data: null, error: null }),
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: [], error: null }).then(...args)
  }
  return links
}

function selectChain(table: string) {
  const eqs: Array<[string, unknown]> = []
  const ins: Array<[string, unknown[]]> = []
  function matched(): Row[] {
    return (state.rows[table] ?? []).filter((row) =>
      eqs.every(([column, value]) => row[column] === value)
      && ins.every(([column, values]) => values.includes(row[column]))
    )
  }
  function result(): { data: Row[] | null, error: { message: string } | null } {
    const err = state.selectError[table] ?? null
    return err ? { data: null, error: err } : { data: matched(), error: null }
  }
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => {
      eqs.push([column, value])
      state.filters.push({ table, column, value })
      return links
    },
    in: (column: string, values: unknown[]) => { ins.push([column, values]); return links },
    order: () => links,
    limit: () => links,
    maybeSingle: () => {
      const r = result()
      return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error })
    },
    then: (...args: Parameters<Promise<unknown>['then']>) => Promise.resolve(result()).then(...args)
  }
  return links
}

/** Insert behaves like the real table: rows become readable by later selects,
 *  which is what makes reloadPost() after createPost() meaningful. */
function insertChain(table: string, values: unknown) {
  state.inserts.push({ table, values })
  const err = state.writeError[table] ?? null
  const created: Row[] = []
  if (!err) {
    for (const value of (Array.isArray(values) ? values : [values]) as Row[]) {
      const row: Row = {
        id: `${table}-${++state.seq}`,
        kind: 'text',
        artifact: null,
        like_count: 0,
        comment_count: 0,
        install_count: 0,
        pinned_at: null,
        created_at: '2026-07-20T00:00:00.000Z',
        updated_at: '2026-07-20T00:00:00.000Z',
        position: 0,
        ...value
      }
      created.push(row)
      state.rows[table] = [...(state.rows[table] ?? []), row]
    }
  }
  const links: Record<string, unknown> = {
    select: () => ({
      single: async () => err ? { data: null, error: err } : { data: created[0] ?? null, error: null }
    }),
    then: (...args: Parameters<Promise<unknown>['then']>) => Promise.resolve({ error: err }).then(...args)
  }
  return links
}

function deleteChain(table: string) {
  state.deletes.push(table)
  const eqs: Array<[string, unknown]> = []
  const err = state.writeError[table] ?? null
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { eqs.push([column, value]); return links },
    then: (...args: Parameters<Promise<unknown>['then']>) => {
      if (!err) {
        state.rows[table] = (state.rows[table] ?? []).filter(
          (row) => !eqs.every(([column, value]) => row[column] === value)
        )
      }
      return Promise.resolve({ error: err }).then(...args)
    }
  }
  return links
}

const ourChannels = new WeakSet<object>()

function makeChannel(mine: boolean) {
  const ch: Record<string, unknown> = {
    on: (_event: string, opts: Record<string, unknown>, cb: (payload: Payload) => void) => {
      if (mine) state.bindings.push({ opts, cb })
      return ch
    },
    subscribe: (cb?: (status: string) => void) => {
      if (mine && cb) state.subscribeCb = cb
      return ch
    },
    send: async () => 'ok',
    track: async () => 'ok',
    untrack: async () => 'ok',
    presenceState: () => ({}),
    unsubscribe: async () => 'ok'
  }
  if (mine) ourChannels.add(ch)
  return ch
}

const client = {
  from: (table: string) => ({
    select: () => OUR_TABLES.includes(table) ? selectChain(table) : stubChain(),
    insert: (values: unknown) => OUR_TABLES.includes(table) ? insertChain(table, values) : stubChain(),
    delete: () => OUR_TABLES.includes(table) ? deleteChain(table) : stubChain()
  }),
  rpc: (fn: string, args: unknown) => {
    if (fn !== 'set_post_pinned') return Promise.resolve({ data: null, error: null })
    state.rpcCalls.push({ fn, args })
    return Promise.resolve({ data: null, error: state.rpcError })
  },
  channel: (topic: string) => {
    const mine = isOurChannel(topic)
    if (mine) state.channels.push(topic)
    return makeChannel(mine)
  },
  removeChannel: (channel: unknown) => {
    if (ourChannels.has(channel as object)) state.removals++
    return Promise.resolve('ok')
  },
  storage: {
    from: (_bucket: string) => ({
      upload: async (path: string, _file: File, opts?: { contentType?: string }) => {
        state.uploads.push({ path, contentType: opts?.contentType })
        return { error: state.uploadError }
      },
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test/${path}` } }),
      remove: async (paths: string[]) => { state.removed.push(paths); return { error: null } }
    })
  }
}

mockNuxtImport('useSupabaseClient', () => () => client)

function profileRow(over: Row = {}): Row {
  return {
    id: 'p1',
    username: 'ada',
    display_name: 'Ada',
    avatar_url: null,
    default_post_visibility: 'contacts',
    ...over
  }
}

const asProfile = (row: Row) => row as unknown as PublicProfile

function postRow(id: string, over: Row = {}): Row {
  return {
    id,
    profile_id: 'p1',
    body: `post ${id}`,
    kind: 'text',
    artifact: null,
    visibility: 'public',
    like_count: 0,
    comment_count: 0,
    install_count: 0,
    pinned_at: null,
    created_at: '2026-07-01T00:00:00.000Z',
    updated_at: '2026-07-01T00:00:00.000Z',
    ...over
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

const asPost = (row: Row) => ({ ...row, media: [] }) as unknown as ProfileFeedPost

/** Fire the handler bound for one of the two subscribed tables. */
function emit(index: number, payload: Payload) {
  state.bindings[index]!.cb(payload)
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('useProfileFeed', () => {
  beforeEach(() => {
    reset()
  })

  it('normalises the handle, hydrates posts with media and sorts both', async () => {
    state.rows.profiles = [profileRow()]
    state.rows.profile_posts = [
      postRow('older', { created_at: '2026-07-01T00:00:00.000Z' }),
      postRow('newer', { created_at: '2026-07-05T00:00:00.000Z' }),
      postRow('pinned', { created_at: '2026-06-01T00:00:00.000Z', pinned_at: '2026-07-09T00:00:00.000Z' })
    ]
    // Deliberately out of position order — the composable is what must sort it.
    state.rows.profile_post_media = [mediaRow('m2', 'newer', 1), mediaRow('m1', 'newer', 0)]

    const feed = useProfileFeed()
    // NOTE: the '@' is stripped BEFORE the trim, so a LEADING space defeats it
    // (' @ada' queries for '@ada'). Pinned as-is rather than papered over —
    // see the sourceBugs note that came out of this file.
    await feed.loadByUsername('@Ada  ')

    expect(state.filters.find((f) => f.table === 'profiles' && f.column === 'username')).toEqual({
      table: 'profiles', column: 'username', value: 'ada'
    })
    expect(feed.profile.value?.id).toBe('p1')
    // The `pinned_at desc, created_at desc` ordering is applied by PostgREST on
    // load, so the composable keeps the row order it was handed.
    expect(feed.posts.value.map((p) => p.id)).toEqual(['older', 'newer', 'pinned'])
    expect(feed.posts.value.find((p) => p.id === 'newer')!.media.map((m) => m.id)).toEqual(['m1', 'm2'])
    expect(feed.posts.value.find((p) => p.id === 'older')!.media).toEqual([])
    expect(feed.loading.value).toBe(false)
    expect(feed.error.value).toBeNull()
  })

  it('an unknown handle clears the profile without subscribing to anything', async () => {
    const feed = useProfileFeed()
    await feed.loadByUsername('ghost')
    expect(feed.profile.value).toBeNull()
    expect(feed.posts.value).toEqual([])
    expect(feed.error.value).toBeNull()
    expect(state.channels).toEqual([])
  })

  it('surfaces a load failure, falling back to a readable message', async () => {
    state.selectError.profiles = { message: '   ' }
    const feed = useProfileFeed()
    await feed.loadByUsername('ada')
    expect(feed.error.value).toBe('Could not load profile')
    expect(feed.loading.value).toBe(false)

    state.selectError.profiles = null
    state.rows.profiles = [profileRow()]
    state.selectError.profile_post_media = { message: 'media down' }
    state.rows.profile_posts = [postRow('a')]
    await feed.loadByUsername('ada')
    expect(feed.error.value).toBe('media down')
  })

  it('setInitialProfile sorts pinned-first then newest, sorts media, and subscribes', () => {
    const feed = useProfileFeed()
    feed.setInitialProfile(asProfile(profileRow()), [
      { ...asPost(postRow('a', { created_at: '2026-07-01T00:00:00.000Z' })) },
      { ...asPost(postRow('b', { created_at: '2026-07-08T00:00:00.000Z' })) },
      {
        ...asPost(postRow('pin', { created_at: '2026-01-01T00:00:00.000Z', pinned_at: '2026-07-02T00:00:00.000Z' })),
        media: [mediaRow('m2', 'pin', 5), mediaRow('m1', 'pin', 1)] as unknown as ProfileFeedPost['media']
      }
    ])

    expect(feed.posts.value.map((p) => p.id)).toEqual(['pin', 'b', 'a'])
    expect(feed.posts.value[0]!.media.map((m) => m.id)).toEqual(['m1', 'm2'])
    expect(state.channels).toEqual(['profile-feed:p1'])
    expect(state.bindings[0]!.opts).toMatchObject({ table: 'profile_posts', filter: 'profile_id=eq.p1' })
    expect(state.bindings[1]!.opts).toMatchObject({ table: 'profile_post_media', filter: 'profile_id=eq.p1' })

    expect(feed.live.value).toBe(false)
    state.subscribeCb!('SUBSCRIBED')
    expect(feed.live.value).toBe(true)
    state.subscribeCb!('CLOSED')
    expect(feed.live.value).toBe(false)
  })

  it('setInitialProfile(null) tears the channel down', () => {
    const feed = useProfileFeed()
    feed.setInitialProfile(asProfile(profileRow()))
    state.subscribeCb!('SUBSCRIBED')
    feed.setInitialProfile(null)
    expect(state.removals).toBe(1)
    expect(feed.live.value).toBe(false)
  })

  it('patchProfile merges metadata without touching posts or the channel', () => {
    const feed = useProfileFeed()
    feed.setInitialProfile(asProfile(profileRow()), [asPost(postRow('a'))])

    feed.patchProfile(asProfile({ id: 'p1', avatar_url: 'https://cdn.test/new.png' }))
    expect(feed.profile.value?.avatar_url).toBe('https://cdn.test/new.png')
    // Fields absent from the patch survive.
    expect(feed.profile.value?.username).toBe('ada')
    expect(feed.posts.value.map((p) => p.id)).toEqual(['a'])
    expect(state.removals).toBe(0)
  })

  it('a realtime DELETE drops the row locally; an UPDATE and a media change re-read it', async () => {
    state.rows.profile_posts = [postRow('a'), postRow('b')]
    const feed = useProfileFeed()
    feed.setInitialProfile(asProfile(profileRow()), [asPost(postRow('a')), asPost(postRow('b'))])

    emit(0, { eventType: 'DELETE', old: { id: 'a' }, new: {} })
    expect(feed.posts.value.map((p) => p.id)).toEqual(['b'])

    // A media insert for b re-reads b — including its (new) media rows.
    state.rows.profile_post_media = [mediaRow('m1', 'b', 0)]
    emit(1, { eventType: 'INSERT', new: { post_id: 'b' } })
    await flush()
    expect(feed.posts.value.find((p) => p.id === 'b')!.media.map((m) => m.id)).toEqual(['m1'])

    // An UPDATE for a post that is no longer in the window re-adds it.
    state.rows.profile_posts = [...(state.rows.profile_posts ?? []), postRow('c', { created_at: '2026-08-01T00:00:00.000Z' })]
    emit(0, { eventType: 'UPDATE', old: {}, new: { id: 'c' } })
    await flush()
    expect(feed.posts.value.map((p) => p.id)).toEqual(['c', 'b'])
  })

  it('a media event without a post_id is ignored', async () => {
    const feed = useProfileFeed()
    feed.setInitialProfile(asProfile(profileRow()))
    emit(1, { eventType: 'DELETE', new: null, old: {} })
    await flush()
    expect(state.filters.filter((f) => f.table === 'profile_posts')).toEqual([])
  })

  it('createPost refuses without a profile, without content, or with a bad file type', async () => {
    const feed = useProfileFeed()
    expect((await feed.createPost('hello')).error).toBe('Profile not loaded')

    feed.setInitialProfile(asProfile(profileRow()))
    expect((await feed.createPost('   ')).error).toBe('Write something or add media first.')
    expect((await feed.createPost('', [new File(['x'], 'a.pdf', { type: 'application/pdf' })])).error)
      .toBe('Only image and video files are supported.')
    expect(state.inserts).toEqual([])
  })

  it('createPost stamps the owner default visibility, uploads media in order, then reloads', async () => {
    const feed = useProfileFeed()
    feed.setInitialProfile(asProfile(profileRow({ default_post_visibility: 'contacts' })))

    const { error } = await feed.createPost('  hi there  ', [
      new File(['a'], 'shot.PNG', { type: 'image/png' }),
      new File(['b'], 'clip.mp4', { type: 'video/mp4' })
    ])
    expect(error).toBeUndefined()

    expect(state.inserts[0]).toMatchObject({
      table: 'profile_posts',
      values: { profile_id: 'p1', body: 'hi there', visibility: 'contacts' }
    })
    expect(state.uploads).toHaveLength(2)
    expect(state.uploads[0]!.path).toMatch(/^p1\/profile_posts-1\/0-\d+\.png$/)
    expect(state.uploads[1]!.path).toMatch(/^p1\/profile_posts-1\/1-\d+\.mp4$/)
    expect(state.uploads[0]!.contentType).toBe('image/png')

    const media = state.inserts[1]!.values as Array<Record<string, unknown>>
    expect(media.map((m) => m.media_type)).toEqual(['image', 'video'])
    expect(media.map((m) => m.position)).toEqual([0, 1])
    expect(media[0]!.url).toBe(`https://cdn.test/${state.uploads[0]!.path}`)

    // The reload put the freshly-created post into the window.
    expect(feed.posts.value.map((p) => p.id)).toEqual(['profile_posts-1'])
    expect(feed.posts.value[0]!.media).toHaveLength(2)
    expect(feed.posting.value).toBe(false)
  })

  it('createPost falls back to public for an unrecognised default visibility', async () => {
    const feed = useProfileFeed()
    feed.setInitialProfile(asProfile(profileRow({ default_post_visibility: 'nonsense' })))
    await feed.createPost('x')
    expect(state.inserts[0]!.values).toMatchObject({ visibility: 'public' })
  })

  it('createPost stops at the first failure and reports it', async () => {
    const feed = useProfileFeed()
    feed.setInitialProfile(asProfile(profileRow()))

    state.writeError.profile_posts = { message: 'rls' }
    expect((await feed.createPost('x')).error).toBe('rls')
    expect(feed.posting.value).toBe(false)

    state.writeError.profile_posts = null
    state.uploadError = { message: 'bucket full' }
    const res = await feed.createPost('x', [new File(['a'], 'a.png', { type: 'image/png' })])
    expect(res.error).toBe('bucket full')
    // The media row is never written when the upload failed.
    expect(state.inserts.filter((i) => i.table === 'profile_post_media')).toEqual([])
  })

  it('createPost caps attachments at eight files', async () => {
    const feed = useProfileFeed()
    feed.setInitialProfile(asProfile(profileRow()))
    const files = Array.from({ length: 12 }, (_, i) => new File(['x'], `f${i}.png`, { type: 'image/png' }))
    await feed.createPost('many', files)
    expect(state.uploads).toHaveLength(8)
  })

  it('setPinned calls the RPC and re-sorts the window immediately', async () => {
    const feed = useProfileFeed()
    feed.setInitialProfile(asProfile(profileRow()), [
      asPost(postRow('a', { created_at: '2026-07-08T00:00:00.000Z' })),
      asPost(postRow('b', { created_at: '2026-07-01T00:00:00.000Z' }))
    ])
    expect(feed.posts.value.map((p) => p.id)).toEqual(['a', 'b'])

    const target = feed.posts.value.find((p) => p.id === 'b')!
    const { error } = await feed.setPinned(target, true)
    expect(error).toBeUndefined()
    expect(state.rpcCalls[0]).toEqual({ fn: 'set_post_pinned', args: { p_post_id: 'b', p_pinned: true } })
    expect(target.pinned_at).not.toBeNull()
    expect(feed.posts.value.map((p) => p.id)).toEqual(['b', 'a'])

    await feed.setPinned(target, false)
    expect(target.pinned_at).toBeNull()
    expect(feed.posts.value.map((p) => p.id)).toEqual(['a', 'b'])
  })

  it('setPinned reports an RPC failure and leaves the order alone', async () => {
    const feed = useProfileFeed()
    feed.setInitialProfile(asProfile(profileRow()), [asPost(postRow('a')), asPost(postRow('b'))])
    state.rpcError = { message: 'not the owner' }
    const target = feed.posts.value[1]!
    expect((await feed.setPinned(target, true)).error).toBe('not the owner')
    expect(target.pinned_at).toBeNull()
  })

  it('deletePost removes the row, drops it from the window and cleans up storage', async () => {
    const feed = useProfileFeed()
    const withMedia = {
      ...asPost(postRow('a')),
      media: [mediaRow('m1', 'a', 0), mediaRow('m2', 'a', 1)] as unknown as ProfileFeedPost['media']
    }
    feed.setInitialProfile(asProfile(profileRow()), [withMedia, asPost(postRow('b'))])

    const { error } = await feed.deletePost(feed.posts.value.find((p) => p.id === 'a')!)
    expect(error).toBeUndefined()
    expect(state.deletes).toEqual(['profile_posts'])
    expect(feed.posts.value.map((p) => p.id)).toEqual(['b'])
    expect(state.removed).toEqual([['p1/a/m1', 'p1/a/m2']])
  })

  it('a failed delete keeps the post and touches no storage', async () => {
    const feed = useProfileFeed()
    feed.setInitialProfile(asProfile(profileRow()), [asPost(postRow('a'))])
    state.writeError.profile_posts = { message: 'denied' }
    expect((await feed.deletePost(feed.posts.value[0]!)).error).toBe('denied')
    expect(feed.posts.value).toHaveLength(1)
    expect(state.removed).toEqual([])
  })

  it('loadProfile hydrates an already-known profile and reports a post failure', async () => {
    state.rows.profile_posts = [postRow('a')]
    const feed = useProfileFeed()
    await feed.loadProfile(asProfile(profileRow()))
    expect(feed.posts.value.map((p) => p.id)).toEqual(['a'])
    expect(state.channels).toEqual(['profile-feed:p1'])

    state.selectError.profile_posts = { message: 'boom' }
    await feed.loadProfile(asProfile(profileRow()))
    expect(feed.error.value).toBe('boom')
    expect(feed.loading.value).toBe(false)
  })

  it('startRealtime replaces an existing subscription rather than stacking one', () => {
    const feed = useProfileFeed()
    feed.startRealtime('p1')
    feed.startRealtime('p2')
    expect(state.removals).toBe(1)
    expect(state.channels).toEqual(['profile-feed:p1', 'profile-feed:p2'])

    feed.stopRealtime()
    expect(state.removals).toBe(2)
    // A second stop is a no-op, not a double removal.
    feed.stopRealtime()
    expect(state.removals).toBe(2)
  })
})
