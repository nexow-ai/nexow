// @vitest-environment node
//
// loadReputationStats — the snapshot the badges are computed from.
//
// The part worth pinning is the friend-tag tally, because it is the only stat
// here that isn't a `count: exact` head query: per-tag totals need the rows
// themselves, so the counting happens in JS and can actually be wrong. A miscount
// shows up as a badge at the wrong tier, which is the kind of bug nobody reports
// because it just looks like the thresholds are odd.
//
// Three properties matter: every registry tag reports a number even at zero (a
// badge must read 0, never undefined), a tag the registry doesn't know still
// counts toward BREADTH but not toward any one badge, and the tally is scoped to
// the owner — these are private labels and the query says so.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { FRIEND_TAGS } from '~/utils/community/friendTags'
// The stat key lives with the badges, not the tag registry: it is the seam
// between "what tags exist" and "what reputation counts".
import { friendTagStatKey } from '~/utils/reputation'

vi.mock('~/widgets/db', () => ({
  getLibrary: () => Promise.resolve([]),
  isDraftEntry: () => false
}))

type Row = Record<string, unknown>

const state = {
  tables: {} as Record<string, Row[]>,
  filters: [] as Array<{ table: string, column: string, value: unknown }>,
  /** How many times each table was queried — one entry per attempt, retries included. */
  hits: {} as Record<string, number>,
  /** Tables that answer with an error, and how many times before they recover. */
  failing: {} as Record<string, number>
}

function chain(table: string) {
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => {
      state.filters.push({ table, column, value })
      return links
    },
    neq: () => links,
    or: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => {
      state.hits[table] = (state.hits[table] ?? 0) + 1
      const remaining = state.failing[table] ?? 0
      if (remaining > 0) {
        state.failing[table] = remaining - 1
        // Shape of a refused PostgREST call: no throw, no data, an error object.
        return Promise.resolve({ data: null, count: null, error: { message: 'Service Unavailable' } }).then(...args)
      }
      const rows = state.tables[table] ?? []
      return Promise.resolve({ data: rows, count: rows.length, error: null }).then(...args)
    }
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({ select: () => chain(table) }))
} as unknown as Parameters<typeof import('~/utils/reputationLoad')['loadReputationStats']>[0]

async function load() {
  const { loadReputationStats } = await import('~/utils/reputationLoad')
  return loadReputationStats(client, 'viewer-1', '2026-01-01T00:00:00Z')
}

function tags(...slugs: string[]): Row[] {
  return slugs.map((tag) => ({ tag }))
}

beforeEach(() => {
  state.tables = {}
  state.filters = []
  state.hits = {}
  state.failing = {}
  vi.clearAllMocks()
})

describe('loadReputationStats friend tags', () => {
  it('reports every registry tag as a number, even with nothing tagged', async () => {
    const stats = await load()

    for (const tag of FRIEND_TAGS) {
      expect(stats[friendTagStatKey(tag)]).toBe(0)
    }
    expect(stats.tagKindsUsed).toBe(0)
  })

  it('counts each tag independently', async () => {
    state.tables.profile_friend_tags = tags('close', 'close', 'close', 'work', 'family')

    const stats = await load()

    expect(stats.closeTags).toBe(3)
    expect(stats.workTags).toBe(1)
    expect(stats.familyTags).toBe(1)
    expect(stats.teamTags).toBe(0)
  })

  it('counts one person under several tags once per tag', async () => {
    // Someone can be Family AND Work — the whole reason tags aren't a rung.
    state.tables.profile_friend_tags = tags('family', 'work')

    const stats = await load()

    expect(stats.familyTags).toBe(1)
    expect(stats.workTags).toBe(1)
    expect(stats.tagKindsUsed).toBe(2)
  })

  it('counts distinct kinds, not rows, for the breadth medal', async () => {
    state.tables.profile_friend_tags = tags('close', 'close', 'close', 'work')

    const stats = await load()

    expect(stats.tagKindsUsed).toBe(2)
  })

  it('lets an unknown slug count toward breadth but not toward a badge', async () => {
    // A tag from a newer client. It is still a tag the owner used, so breadth
    // counts it — but there is no badge it could belong to.
    state.tables.profile_friend_tags = tags('close', 'neighbour')

    const stats = await load()

    expect(stats.closeTags).toBe(1)
    expect(stats.tagKindsUsed).toBe(2)
    expect(Object.keys(stats)).not.toContain('neighbourTags')
  })

  it('ignores a row with no tag rather than counting an empty kind', async () => {
    state.tables.profile_friend_tags = [{ tag: '' }, { tag: 'close' }]

    const stats = await load()

    expect(stats.closeTags).toBe(1)
    expect(stats.tagKindsUsed).toBe(1)
  })

  it('asks only for the viewer\'s own labels', async () => {
    state.tables.profile_friend_tags = tags('close')

    await load()

    expect(state.filters).toContainEqual({
      table: 'profile_friend_tags',
      column: 'owner_id',
      value: 'viewer-1'
    })
  })

  it('agrees with the stat key the badges read', async () => {
    state.tables.profile_friend_tags = tags('mentor')

    const stats = await load()

    // Loader and registry must name the same field, or a badge reads undefined.
    expect(stats[friendTagStatKey('mentor')]).toBe(1)
  })

  it('leaves the rest of the snapshot alone', async () => {
    state.tables.profile_friend_tags = tags('close')
    state.tables.profile_posts = [{ like_count: 2, comment_count: 1, created_at: '2026-01-02T12:00:00Z' }]
    state.tables.profile_boards = [{ id: 'b1' }, { id: 'b2' }]

    const stats = await load()

    expect(stats.posts).toBe(1)
    expect(stats.likesReceived).toBe(2)
    expect(stats.boards).toBe(2)
  })
})

// Widget chat build feedback: "Went well" → widget_build_likes, "Report build" →
// widget_build_reports. Counted separately from community likes/reports so the
// Green light / Build flagger badges cannot be farmed from the feed.
describe('loadReputationStats build feedback', () => {
  it('counts the viewer\'s own build likes and reports', async () => {
    state.tables.widget_build_likes = [{ id: 'l1' }, { id: 'l2' }, { id: 'l3' }]
    state.tables.widget_build_reports = [{ id: 'r1' }]

    const stats = await load()

    expect(stats.buildLikesGiven).toBe(3)
    expect(stats.buildReportsFiled).toBe(1)
  })

  it('asks only for the viewer\'s own build feedback rows', async () => {
    state.tables.widget_build_likes = [{ id: 'l1' }]
    state.tables.widget_build_reports = [{ id: 'r1' }]

    await load()

    expect(state.filters).toContainEqual({
      table: 'widget_build_likes',
      column: 'liker_id',
      value: 'viewer-1'
    })
    expect(state.filters).toContainEqual({
      table: 'widget_build_reports',
      column: 'reporter_id',
      value: 'viewer-1'
    })
  })

  it('floors missing build feedback tables at zero', async () => {
    const stats = await load()

    expect(stats.buildLikesGiven).toBe(0)
    expect(stats.buildReportsFiled).toBe(0)
  })
})

// A snapshot is a dozen owner-scoped counts fired at once, and BOTH callers want
// it at boot. Those two facts are what put Supabase over its pool and turned
// counts into 503s — which arrive as `{ error }`, not as a throw, so the old code
// read them as a real zero.
describe('loadReputationStats under a saturated pool', () => {
  it('retries a refused count instead of reporting it as zero', async () => {
    state.tables.profile_boards = [{ id: 'b1' }, { id: 'b2' }]
    state.failing.profile_boards = 1

    const stats = await load()

    expect(stats.boards).toBe(2)
    expect(state.hits.profile_boards).toBe(2)
  })

  // One retry, not a loop: past that it is not congestion, and a snapshot that
  // hammers a struggling pool makes the outage worse.
  it('gives up after one retry, floored at zero', async () => {
    state.tables.profile_boards = [{ id: 'b1' }]
    state.failing.profile_boards = 5

    const stats = await load()

    expect(stats.boards).toBe(0)
    expect(state.hits.profile_boards).toBe(2)
  })

  it('leaves the queries that succeeded untouched', async () => {
    state.tables.profile_boards = [{ id: 'b1' }]
    state.tables.profile_posts = [{ like_count: 3, comment_count: 0, created_at: '2026-01-02T12:00:00Z' }]
    state.failing.profile_boards = 1

    const stats = await load()

    expect(stats.likesReceived).toBe(3)
    expect(state.hits.profile_posts).toBe(1)
  })

  it('collapses concurrent callers into one burst', async () => {
    state.tables.profile_boards = [{ id: 'b1' }]

    const [a, b] = await Promise.all([load(), load()])

    expect(a).toEqual(b)
    expect(state.hits.profile_boards).toBe(1)
  })

  // Sharing must not outlive the request: the card is refreshed precisely because
  // the numbers moved, so a second ASK has to be a second read.
  it('does not cache once the burst has settled', async () => {
    await load()
    await load()

    expect(state.hits.profile_posts).toBe(2)
  })

  // accountAgeDays is derived from createdAt, so two callers passing different
  // dates are asking different questions and must not share an answer.
  it('keeps callers with a different creation date apart', async () => {
    const { loadReputationStats } = await import('~/utils/reputationLoad')
    const [young, old] = await Promise.all([
      loadReputationStats(client, 'viewer-1', new Date(Date.now() - 2 * 86_400_000).toISOString()),
      loadReputationStats(client, 'viewer-1', new Date(Date.now() - 200 * 86_400_000).toISOString())
    ])

    expect(young.accountAgeDays).toBe(2)
    expect(old.accountAgeDays).toBe(200)
  })
})
