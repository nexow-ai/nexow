// @vitest-environment node
//
// loadReputationStats — the snapshot the badges are computed from.
//
// The part worth pinning is the contact-tag tally, because it is the only stat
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
import { CONTACT_TAGS } from '~/utils/community/contactTags'
// The stat key lives with the badges, not the tag registry: it is the seam
// between "what tags exist" and "what reputation counts".
import { contactTagStatKey } from '~/utils/reputation'

vi.mock('~/widgets/db', () => ({
  getLibrary: () => Promise.resolve([]),
  isDraftEntry: () => false
}))

type Row = Record<string, unknown>

const state = {
  tables: {} as Record<string, Row[]>,
  filters: [] as Array<{ table: string, column: string, value: unknown }>
}

function chain(table: string) {
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => {
      state.filters.push({ table, column, value })
      return links
    },
    or: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => {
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
  vi.clearAllMocks()
})

describe('loadReputationStats contact tags', () => {
  it('reports every registry tag as a number, even with nothing tagged', async () => {
    const stats = await load()

    for (const tag of CONTACT_TAGS) {
      expect(stats[contactTagStatKey(tag)]).toBe(0)
    }
    expect(stats.tagKindsUsed).toBe(0)
  })

  it('counts each tag independently', async () => {
    state.tables.profile_contact_tags = tags('friend', 'friend', 'friend', 'work', 'family')

    const stats = await load()

    expect(stats.friendTags).toBe(3)
    expect(stats.workTags).toBe(1)
    expect(stats.familyTags).toBe(1)
    expect(stats.teamTags).toBe(0)
  })

  it('counts one person under several tags once per tag', async () => {
    // Someone can be Family AND Work — the whole reason tags aren't a rung.
    state.tables.profile_contact_tags = tags('family', 'work')

    const stats = await load()

    expect(stats.familyTags).toBe(1)
    expect(stats.workTags).toBe(1)
    expect(stats.tagKindsUsed).toBe(2)
  })

  it('counts distinct kinds, not rows, for the breadth medal', async () => {
    state.tables.profile_contact_tags = tags('friend', 'friend', 'friend', 'work')

    const stats = await load()

    expect(stats.tagKindsUsed).toBe(2)
  })

  it('lets an unknown slug count toward breadth but not toward a badge', async () => {
    // A tag from a newer client. It is still a tag the owner used, so breadth
    // counts it — but there is no badge it could belong to.
    state.tables.profile_contact_tags = tags('friend', 'neighbour')

    const stats = await load()

    expect(stats.friendTags).toBe(1)
    expect(stats.tagKindsUsed).toBe(2)
    expect(Object.keys(stats)).not.toContain('neighbourTags')
  })

  it('ignores a row with no tag rather than counting an empty kind', async () => {
    state.tables.profile_contact_tags = [{ tag: '' }, { tag: 'friend' }]

    const stats = await load()

    expect(stats.friendTags).toBe(1)
    expect(stats.tagKindsUsed).toBe(1)
  })

  it('asks only for the viewer\'s own labels', async () => {
    state.tables.profile_contact_tags = tags('friend')

    await load()

    expect(state.filters).toContainEqual({
      table: 'profile_contact_tags',
      column: 'owner_id',
      value: 'viewer-1'
    })
  })

  it('agrees with the stat key the badges read', async () => {
    state.tables.profile_contact_tags = tags('mentor')

    const stats = await load()

    // Loader and registry must name the same field, or a badge reads undefined.
    expect(stats[contactTagStatKey('mentor')]).toBe(1)
  })

  it('leaves the rest of the snapshot alone', async () => {
    state.tables.profile_contact_tags = tags('friend')
    state.tables.profile_posts = [{ like_count: 2, comment_count: 1, created_at: '2026-01-02T12:00:00Z' }]
    state.tables.profile_boards = [{ id: 'b1' }, { id: 'b2' }]

    const stats = await load()

    expect(stats.posts).toBe(1)
    expect(stats.likesReceived).toBe(2)
    expect(stats.boards).toBe(2)
  })
})
