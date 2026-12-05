// @vitest-environment node
//
// The DAO's people: GET /api/dao/people (ranking, streaks, badges, who voted today),
// avatars on votes, and the voter stacks on the proposal list and detail. What must
// hold:
//   * the leaderboard is active members by weight, then votes cast, then who joined
//     first — top 50;
//   * a streak counts ballots voted on in a row, newest first; a ballot still open that
//     they haven't voted on doesn't break it; ballots from before they joined don't count;
//   * every badge has exactly its rule;
//   * "active today" is the last 24 h, most recent first, capped at 12 (count uncapped);
//   * a voter stack is the latest 5 confirmed voters, newest first, read in ONE
//     dao_votes query and ONE profiles query for the whole list;
//   * every read is bounded.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import {
  ACTIVE_TODAY_SIZE,
  buildPeople,
  LEADERBOARD_SIZE,
  streakOf,
  type PeopleBallotRow,
  type PeopleMemberRow,
  type PeopleRows,
  type PeopleVoteRow
} from '../../../server/utils/dao/people'
import { latestVoters, type ProfileFace } from '../../../server/utils/dao/views'
import type { DaoPeople, DaoProposalView } from '~/dao/types'

// ── An in-memory PostgREST stand-in: it really filters, orders, limits and projects
//    the selected columns, and records every read so the tests can count them. ──

type Row = Record<string, unknown>
interface Read { table: string; columns: string; limit: number | null }

const store = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  reads: [] as { table: string; columns: string; limit: number | null }[],
  missing: new Set<string>()
}))

function fakeDb() {
  return {
    from(table: string) {
      const read: Read = { table, columns: '*', limit: null }
      const preds: ((r: Row) => boolean)[] = []
      let order: { col: string; asc: boolean } | null = null
      let single = false
      const run = () => {
        store.reads.push(read)
        if (store.missing.has(table)) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` } }
        let rows = (store.tables[table] ?? []).filter(r => preds.every(p => p(r)))
        if (order) {
          const { col, asc } = order
          rows = [...rows].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : String(a[col]) > String(b[col]) ? 1 : 0) * (asc ? 1 : -1))
        }
        if (read.limit != null) rows = rows.slice(0, read.limit)
        const cols = read.columns === '*' ? null : read.columns.split(',').map(c => c.trim())
        const out = rows.map(r => (cols ? Object.fromEntries(cols.map(c => [c, r[c] ?? null])) : { ...r }))
        return single ? { data: out[0] ?? null, error: null } : { data: out, error: null }
      }
      const q = {
        select(columns: string) { read.columns = columns; return q },
        eq(col: string, v: unknown) { preds.push(r => r[col] === v); return q },
        neq(col: string, v: unknown) { preds.push(r => r[col] !== v); return q },
        in(col: string, vs: unknown[]) { preds.push(r => vs.includes(r[col])); return q },
        is(col: string, v: unknown) { preds.push(r => (r[col] ?? null) === v); return q },
        not(col: string, op: string, v: unknown) {
          if (op !== 'is') throw new Error(`fake: not.${op}`)
          preds.push(r => (r[col] ?? null) !== v)
          return q
        },
        order(col: string, opts?: { ascending?: boolean }) { order = { col, asc: opts?.ascending ?? true }; return q },
        limit(n: number) { read.limit = n; return q },
        maybeSingle() { single = true; return Promise.resolve(run()) },
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          return Promise.resolve(run()).then(resolve, reject)
        }
      }
      return q
    }
  }
}

vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => fakeDb() }))
const dao = vi.hoisted(() => ({ enabled: true }))
vi.mock('~~/server/utils/dao/settings', () => ({
  requireDao: vi.fn(() => {
    if (!dao.enabled) throw (globalThis as unknown as { createError: typeof createError }).createError({ statusCode: 503, statusMessage: 'dao_not_configured' })
    return { enabled: true }
  })
}))
const auth = vi.hoisted(() => ({ userId: null as string | null }))
vi.mock('~~/server/utils/requestUser', async () => (await import('../requestUserMock')).withRequireUserId({ requestUserId: vi.fn(async () => auth.userId) }))

type Handler = (event: unknown) => Promise<any>
let peopleRoute: Handler
let listRoute: Handler
let detailRoute: Handler
beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getQuery = (e: { query?: Record<string, unknown> }) => e.query ?? {}
  g.getRouterParam = (e: { params?: Record<string, string> }, name: string) => e.params?.[name]
  peopleRoute = (await import('~~/server/api/dao/people.get')).default as unknown as Handler
  listRoute = (await import('~~/server/api/dao/proposals/index.get')).default as unknown as Handler
  detailRoute = (await import('~~/server/api/dao/proposals/[id]/index.get')).default as unknown as Handler
})

beforeEach(() => {
  store.tables = {}
  store.reads = []
  store.missing = new Set()
  dao.enabled = true
  auth.userId = null
})

// ── Fixtures ──

const NOW = Date.parse('2026-11-14T12:00:00Z')
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString()
const daysAgo = (d: number) => hoursAgo(d * 24)
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const wallet = (n: number) => `W${String(n).padStart(3, '0')}`

function member(n: number, over: Partial<PeopleMemberRow> = {}): PeopleMemberRow {
  return {
    user_id: uid(n),
    wallet: wallet(n),
    level: 'bronze',
    minted_weight: 0,
    linked_at: daysAgo(100 - n),
    unlinked_at: null,
    is_council: false,
    ...over
  }
}

function vote(n: number, proposal: string, createdAt: string, over: Partial<PeopleVoteRow> = {}): PeopleVoteRow {
  return { voter_id: uid(n), proposal_id: proposal, wallet: wallet(n), created_at: createdAt, ...over }
}

function ballot(id: string, votingAt: string, state = 'defeated', authorId: string | null = null): PeopleBallotRow {
  return { id, state, voting_at: votingAt, author_id: authorId }
}

const rows = (over: Partial<PeopleRows>): PeopleRows => ({ members: [], votes: [], ballots: [], ...over })
const noFaces = new Map<string, ProfileFace>()
const people = (r: Partial<PeopleRows>, faces = noFaces): DaoPeople => buildPeople(rows(r), faces, NOW)
const person = (p: DaoPeople, n: number) => p.leaderboard.find(x => x.userId === uid(n))!

// ── Ranking ──

describe('the leaderboard', () => {
  it('ranks active members by weight, then votes cast, then who joined first', () => {
    const p = people({
      members: [
        member(1, { minted_weight: 10 }),
        member(2, { minted_weight: 40 }),
        member(3, { minted_weight: 10, linked_at: daysAgo(200) }), // ties with 1 on weight and votes, joined first
        member(4, { minted_weight: 10 }), // ties with 1 on weight, more votes
        member(5, { minted_weight: 99, unlinked_at: daysAgo(1) }) // unlinked: not a member
      ],
      votes: [vote(4, 'p1', daysAgo(3)), vote(4, 'p2', daysAgo(2))]
    })
    expect(p.leaderboard.map(x => x.wallet)).toEqual([wallet(2), wallet(4), wallet(3), wallet(1)])
    expect(p.members).toBe(4)
  })

  it('keeps the top 50 and counts every active member', () => {
    const members = Array.from({ length: 60 }, (_, i) => member(i + 1, { minted_weight: i + 1 }))
    const p = people({ members })
    expect(p.leaderboard).toHaveLength(LEADERBOARD_SIZE)
    expect(p.leaderboard[0]!.weight).toBe(60)
    expect(p.leaderboard.at(-1)!.weight).toBe(11)
    expect(p.members).toBe(60)
  })

  it('fills each person from their member row, votes and profile', () => {
    const faces = new Map<string, ProfileFace>([[uid(1), { username: 'ada', displayName: 'Ada L.', avatarUrl: 'https://x/ada.png' }]])
    const p = people({
      members: [member(1, { minted_weight: 7, level: 'gold', is_council: true }), member(2)],
      votes: [vote(1, 'p1', daysAgo(5)), vote(1, 'p2', daysAgo(2)), vote(2, 'p1', daysAgo(4))]
    }, faces)
    expect(person(p, 1)).toMatchObject({
      userId: uid(1),
      username: 'ada',
      displayName: 'Ada L.',
      avatarUrl: 'https://x/ada.png',
      wallet: wallet(1),
      level: 'gold',
      weight: 7,
      isCouncil: true,
      votes: 2,
      lastVotedAt: daysAgo(2),
      linkedAt: member(1).linked_at
    })
    // No profile on file: the face is null, never another member's.
    expect(person(p, 2)).toMatchObject({ username: null, displayName: null, avatarUrl: null, votes: 1 })
  })

  it('keeps a member’s votes across a wallet switch (matched by person, not wallet)', () => {
    const p = people({
      members: [member(1, { unlinked_at: daysAgo(10), wallet: 'OLD' }), member(1, { wallet: 'NEW', linked_at: daysAgo(10) })],
      votes: [vote(1, 'p1', daysAgo(20), { wallet: 'OLD' }), vote(1, 'p2', daysAgo(5), { wallet: 'NEW' })]
    })
    expect(p.leaderboard).toHaveLength(1)
    expect(p.leaderboard[0]).toMatchObject({ wallet: 'NEW', votes: 2 })
  })
})

// ── Streaks ──

describe('streaks', () => {
  const linkedAt = daysAgo(30)
  // Newest first, as peopleDraft hands them over.
  const ballots = [
    ballot('b5', daysAgo(1), 'voting'),
    ballot('b4', daysAgo(3), 'voting'),
    ballot('b3', daysAgo(6)),
    ballot('b2', daysAgo(9)),
    ballot('b1', daysAgo(12))
  ]

  it('counts ballots voted on in a row, newest first, and stops at the first one missed', () => {
    expect(streakOf(ballots, linkedAt, new Set(['b5', 'b4', 'b3', 'b2', 'b1']))).toBe(5)
    expect(streakOf(ballots, linkedAt, new Set(['b5', 'b4', 'b3', 'b1']))).toBe(3)
    expect(streakOf(ballots, linkedAt, new Set())).toBe(0)
  })

  it('skips a ballot still open that they have not voted on yet', () => {
    // b5 and b4 are open and unvoted: skipped, not breaking the streak below them.
    expect(streakOf(ballots, linkedAt, new Set(['b3', 'b2']))).toBe(2)
    // An open ballot they DID vote on still counts.
    expect(streakOf(ballots, linkedAt, new Set(['b4', 'b3']))).toBe(2)
  })

  it('a closed ballot they missed ends it, even when older ones were voted', () => {
    expect(streakOf(ballots, linkedAt, new Set(['b5', 'b4', 'b2', 'b1']))).toBe(2)
  })

  it('only counts ballots that opened after they joined', () => {
    // Joined between b3 and b2: b2 and b1 neither count nor break.
    expect(streakOf(ballots, daysAgo(7), new Set(['b5', 'b4', 'b3']))).toBe(3)
    expect(streakOf(ballots, daysAgo(7), new Set(['b5', 'b4', 'b3', 'b2', 'b1']))).toBe(3)
    // Joined after every ballot opened: nothing to count.
    expect(streakOf(ballots, hoursAgo(1), new Set(['b5']))).toBe(0)
  })

  it('is computed per person from their confirmed votes, newest ballot first', () => {
    const p = people({
      members: [member(1, { linked_at: daysAgo(7) }), member(2, { linked_at: daysAgo(30) })],
      // Out of order on purpose: the draft sorts by voting_at.
      ballots: [ballots[2]!, ballots[0]!, ballots[4]!, ballots[1]!, ballots[3]!, ballot('never', null as unknown as string)],
      votes: [
        vote(1, 'b3', daysAgo(5)),
        vote(2, 'b5', hoursAgo(2)), vote(2, 'b3', daysAgo(5)), vote(2, 'b1', daysAgo(11))
      ]
    })
    expect(person(p, 1).streak).toBe(1) // b5, b4 open → skipped; b3 voted; b2 is before they joined
    expect(person(p, 2).streak).toBe(2) // b5 voted, b4 open → skipped, b3 voted, b2 missed
  })
})

// ── Badges ──

describe('badges', () => {
  it('founder: the first 10 members ever linked, counting rows unlinked since', () => {
    const members = Array.from({ length: 12 }, (_, i) => member(i + 1, { linked_at: daysAgo(50 - i) }))
    members[0] = { ...members[0]!, unlinked_at: daysAgo(1) } // a founder who left still took a founding seat
    const p = people({ members })
    const founders = p.leaderboard.filter(x => x.badges.includes('founder')).map(x => x.userId)
    expect(founders.sort()).toEqual(Array.from({ length: 9 }, (_, i) => uid(i + 2)).sort())
    expect(person(p, 11).badges).not.toContain('founder')
    expect(person(p, 12).badges).not.toContain('founder')
  })

  it('council: the council flag', () => {
    const p = people({ members: [member(1, { is_council: true }), member(2)] })
    expect(person(p, 1).badges).toContain('council')
    expect(person(p, 2).badges).not.toContain('council')
  })

  it('streak3 / streak10 at a streak of 3 and 10', () => {
    const ballots = Array.from({ length: 10 }, (_, i) => ballot(`b${i}`, daysAgo(i + 1)))
    const votesFor = (n: number, count: number) => ballots.slice(0, count).map(b => vote(n, b.id, b.voting_at!))
    const p = people({
      members: [member(1, { linked_at: daysAgo(60) }), member(2, { linked_at: daysAgo(60) }), member(3, { linked_at: daysAgo(60) })],
      ballots,
      votes: [...votesFor(1, 2), ...votesFor(2, 3), ...votesFor(3, 10)]
    })
    expect(person(p, 1)).toMatchObject({ streak: 2 })
    expect(person(p, 1).badges).not.toContain('streak3')
    expect(person(p, 2)).toMatchObject({ streak: 3 })
    expect(person(p, 2).badges).toContain('streak3')
    expect(person(p, 2).badges).not.toContain('streak10')
    expect(person(p, 3)).toMatchObject({ streak: 10 })
    expect(person(p, 3).badges).toEqual(expect.arrayContaining(['streak3', 'streak10']))
  })

  it('voter10 / voter50 at 10 and 50 confirmed votes', () => {
    const votesFor = (n: number, count: number) => Array.from({ length: count }, (_, i) => vote(n, `p${i}`, daysAgo(i + 2)))
    const p = people({
      members: [member(1), member(2), member(3)],
      votes: [...votesFor(1, 9), ...votesFor(2, 10), ...votesFor(3, 50)]
    })
    expect(person(p, 1).badges).not.toContain('voter10')
    expect(person(p, 2).badges).toContain('voter10')
    expect(person(p, 2).badges).not.toContain('voter50')
    expect(person(p, 3).badges).toEqual(expect.arrayContaining(['voter10', 'voter50']))
  })

  it('proposer: authored a proposal that reached voting', () => {
    const p = people({
      members: [member(1), member(2)],
      ballots: [ballot('b1', daysAgo(3), 'defeated', uid(1)), { id: 'draft', state: 'submitting', voting_at: null, author_id: uid(2) }]
    })
    expect(person(p, 1).badges).toContain('proposer')
    expect(person(p, 2).badges).not.toContain('proposer')
  })

  it('top3: the first three on the leaderboard, only with voting power', () => {
    const p = people({
      members: [
        member(1, { minted_weight: 30 }),
        member(2, { minted_weight: 20 }),
        member(3, { minted_weight: 0 }), // third, but holds nothing
        member(4, { minted_weight: 0 })
      ]
    })
    expect(person(p, 1).badges).toContain('top3')
    expect(person(p, 2).badges).toContain('top3')
    expect(person(p, 3).badges).not.toContain('top3')
    expect(person(p, 4).badges).not.toContain('top3')
  })

  it('a plain member has none', () => {
    const members = Array.from({ length: 11 }, (_, i) => member(i + 1, { minted_weight: 10 }))
    const p = people({ members: [...members, member(20)] })
    expect(person(p, 20).badges).toEqual([])
  })
})

// ── Active today ──

describe('active today', () => {
  it('is members with a confirmed vote in the last 24 h, most recent first', () => {
    const p = people({
      members: [member(1), member(2), member(3), member(4)],
      votes: [
        vote(1, 'p1', hoursAgo(20)),
        vote(2, 'p1', hoursAgo(2)),
        vote(3, 'p1', hoursAgo(30)), // yesterday
        vote(4, 'p1', hoursAgo(26)), vote(4, 'p2', hoursAgo(9)) // their LATEST vote decides
      ]
    })
    expect(p.activeToday.map(x => x.userId)).toEqual([uid(2), uid(4), uid(1)])
    expect(p.activeTodayCount).toBe(3)
    expect(p.activeToday[0]).toMatchObject({ lastVotedAt: hoursAgo(2), votes: 1 })
  })

  it('shows 12 and counts them all', () => {
    const members = Array.from({ length: 15 }, (_, i) => member(i + 1))
    const votes = members.map((_, i) => vote(i + 1, 'p1', hoursAgo(i + 1)))
    const p = people({ members, votes })
    expect(p.activeToday).toHaveLength(ACTIVE_TODAY_SIZE)
    expect(p.activeTodayCount).toBe(15)
    expect(p.activeToday.map(x => x.userId)).toEqual(Array.from({ length: 12 }, (_, i) => uid(i + 1)))
  })

  it('carries the same badges as the leaderboard', () => {
    const p = people({ members: [member(1, { minted_weight: 5, is_council: true })], votes: [vote(1, 'p1', hoursAgo(1))] })
    expect(p.activeToday[0]!.badges).toEqual(p.leaderboard[0]!.badges)
    expect(p.activeToday[0]!.badges).toEqual(expect.arrayContaining(['council', 'top3', 'founder']))
  })
})

// ── GET /api/dao/people ──

function seedPeople() {
  store.tables.dao_members = [
    { ...member(1, { minted_weight: 10 }) },
    { ...member(2, { minted_weight: 30 }) },
    { ...member(3, { minted_weight: 99, unlinked_at: daysAgo(2) }) }
  ]
  store.tables.dao_votes = [
    { id: 'v1', status: 'confirmed', ...vote(1, 'b1', new Date(Date.now() - 3_600_000).toISOString()) },
    { id: 'v2', status: 'built', ...vote(2, 'b1', new Date(Date.now() - 3_600_000).toISOString()) }
  ]
  store.tables.dao_proposals = [
    { id: 'b1', state: 'voting', voting_at: new Date(Date.now() - 7_200_000).toISOString(), author_id: uid(2), created_at: daysAgo(1) },
    { id: 'd1', state: 'draft', voting_at: null, author_id: uid(1), created_at: daysAgo(1) }
  ]
  store.tables.profiles = [
    { id: uid(1), username: 'ada', display_name: 'Ada', avatar_url: 'https://x/ada.png', email: 'secret' },
    { id: uid(2), username: 'bob', display_name: null, avatar_url: null, email: 'secret' },
    { id: uid(3), username: 'cy', display_name: null, avatar_url: null, email: 'secret' }
  ]
}

describe('GET /api/dao/people', () => {
  it('answers the leaderboard, today and the member count from bounded reads', async () => {
    seedPeople()
    const res: DaoPeople = await peopleRoute({})
    expect(res.leaderboard.map(x => x.username)).toEqual(['bob', 'ada'])
    expect(res.members).toBe(2)
    // Only CONFIRMED votes count: bob's vote is still being built.
    expect(res.leaderboard[1]).toMatchObject({ username: 'ada', displayName: 'Ada', avatarUrl: 'https://x/ada.png', votes: 1, streak: 1 })
    expect(res.leaderboard[0]).toMatchObject({ username: 'bob', votes: 0, streak: 0, lastVotedAt: null })
    expect(res.leaderboard[0]!.badges).toEqual(expect.arrayContaining(['proposer', 'top3']))
    expect(res.leaderboard[1]!.badges).not.toContain('proposer') // their proposal is a draft
    expect(res.activeToday.map(x => x.username)).toEqual(['ada'])
    expect(res.activeTodayCount).toBe(1)

    // Every read is bounded, and profiles are read once, for exactly who is shown,
    // with only the public columns.
    expect(store.reads.every(r => r.limit != null)).toBe(true)
    const profileReads = store.reads.filter(r => r.table === 'profiles')
    expect(profileReads).toHaveLength(1)
    expect(profileReads[0]!.columns).toBe('id, username, display_name, avatar_url')
    expect(JSON.stringify(res)).not.toContain('secret')
    expect(JSON.stringify(res)).not.toContain('"cy"')
  })

  it('is 503 when the DAO is off or its tables are missing', async () => {
    dao.enabled = false
    await expect(peopleRoute({})).rejects.toMatchObject({ statusCode: 503, statusMessage: 'dao_not_configured' })
    dao.enabled = true
    store.missing.add('dao_members')
    await expect(peopleRoute({})).rejects.toMatchObject({ statusCode: 503, statusMessage: 'dao_not_migrated' })
  })

  it('answers an empty DAO without reading profiles', async () => {
    const res: DaoPeople = await peopleRoute({})
    expect(res).toEqual({ leaderboard: [], activeToday: [], activeTodayCount: 0, members: 0 })
    expect(store.reads.filter(r => r.table === 'profiles')).toHaveLength(0)
  })
})

// ── Voter stacks + avatars ──

describe('latestVoters', () => {
  it('keeps the newest 5 per proposal, newest first, whatever order they arrive in', () => {
    const votes = [
      ...Array.from({ length: 8 }, (_, i) => ({ proposal_id: 'a', voter_id: uid(i + 1), created_at: hoursAgo(10 - i) })),
      { proposal_id: 'b', voter_id: uid(9), created_at: hoursAgo(1) }
    ].reverse()
    const stacks = latestVoters(votes)
    expect(stacks.get('a')!.map(v => v.voter_id)).toEqual([uid(8), uid(7), uid(6), uid(5), uid(4)])
    expect(stacks.get('b')!.map(v => v.voter_id)).toEqual([uid(9)])
    expect(stacks.get('c')).toBeUndefined()
  })
})

const P1 = '11111111-1111-4111-8111-111111111111'
const P2 = '22222222-2222-4222-8222-222222222222'
const P3 = '33333333-3333-4333-8333-333333333333'

function proposalRow(id: string, over: Row = {}): Row {
  return {
    id, kind: 'roadmap', governance: 'treasury', author_id: uid(1), author_wallet: wallet(1), title: 'A ballot', body: '',
    payload: { kind: 'roadmap', area: 'product' }, payload_hash: 'a'.repeat(64), description_link: 'https://x', onchain_pubkey: `PK${id}`,
    state: 'voting', tampered_reason: null, yes_weight: 0, no_weight: 0, veto_weight: 0, voter_count: 0,
    voting_at: daysAgo(1), voting_ends_at: null, cooloff_ends_at: null, tx_signatures: {}, post_id: null, created_at: daysAgo(1),
    ...over
  }
}

function voteRow(n: number, proposal: string, createdAt: string, status = 'confirmed'): Row {
  return { id: `v-${proposal}-${n}`, proposal_id: proposal, voter_id: uid(n), wallet: wallet(n), choice: 'approve', weight: 1, status, tx_signature: null, created_at: createdAt }
}

function seedProposals() {
  store.tables.dao_proposals = [
    proposalRow(P1, { created_at: daysAgo(1) }),
    proposalRow(P2, { created_at: daysAgo(2) }),
    proposalRow(P3, { created_at: daysAgo(3) })
  ]
  store.tables.dao_votes = [
    ...Array.from({ length: 7 }, (_, i) => voteRow(i + 1, P1, hoursAgo(20 - i))), // voters 1..7, 7 newest
    voteRow(8, P1, hoursAgo(1), 'built'), // not confirmed: never stacked
    voteRow(2, P2, hoursAgo(5)),
    voteRow(9, P2, hoursAgo(3)) // no profile on file
  ]
  store.tables.profiles = Array.from({ length: 8 }, (_, i) => ({ id: uid(i + 1), username: `u${i + 1}`, display_name: null, avatar_url: `https://x/${i + 1}.png` }))
}

describe('GET /api/dao/proposals voter stacks', () => {
  it('stacks the latest 5 confirmed voters per proposal, newest first, [] when none', async () => {
    seedProposals()
    const list: DaoProposalView[] = await listRoute({ query: { filter: 'live' } })
    const byId = new Map(list.map(p => [p.id, p]))
    expect(byId.get(P1)!.voters).toEqual([7, 6, 5, 4, 3].map(n => ({ userId: uid(n), username: `u${n}`, avatarUrl: `https://x/${n}.png` })))
    expect(byId.get(P2)!.voters).toEqual([
      { userId: uid(9), username: null, avatarUrl: null },
      { userId: uid(2), username: 'u2', avatarUrl: 'https://x/2.png' }
    ])
    expect(byId.get(P3)!.voters).toEqual([])
    expect(byId.get(P1)!.authorUsername).toBe('u1')
  })

  it('reads the stacks in ONE dao_votes query and ONE profiles query for the whole page', async () => {
    seedProposals()
    await listRoute({ query: {} })
    expect(store.reads.filter(r => r.table === 'dao_votes')).toHaveLength(1)
    expect(store.reads.filter(r => r.table === 'profiles')).toHaveLength(1)
    expect(store.reads.every(r => r.limit != null)).toBe(true)
  })

  it('still answers myChoice next to the stack when signed in', async () => {
    seedProposals()
    auth.userId = uid(2)
    const list: DaoProposalView[] = await listRoute({ query: {} })
    expect(list.find(p => p.id === P2)!.myChoice).toBe('approve')
    expect(list.find(p => p.id === P3)!.myChoice).toBeNull()
    expect(store.reads.filter(r => r.table === 'profiles')).toHaveLength(1)
  })
})

describe('GET /api/dao/proposals/[id]', () => {
  it('fills the proposal’s voter stack and every vote’s avatar', async () => {
    seedProposals()
    const detail = await detailRoute({ params: { id: P1 } })
    expect(detail.proposal.voters.map((v: { username: string }) => v.username)).toEqual(['u7', 'u6', 'u5', 'u4', 'u3'])
    expect(detail.votes).toHaveLength(7)
    expect(detail.votes[0]).toMatchObject({ voterId: uid(7), username: 'u7', avatarUrl: 'https://x/7.png' })
    expect(store.reads.filter(r => r.table === 'dao_votes')).toHaveLength(1)
    expect(store.reads.filter(r => r.table === 'profiles')).toHaveLength(1)
  })

  it('a vote whose voter has no profile gets a null avatar', async () => {
    seedProposals()
    const detail = await detailRoute({ params: { id: P2 } })
    expect(detail.votes.map((v: { avatarUrl: string | null }) => v.avatarUrl)).toEqual([null, 'https://x/2.png'])
    expect(detail.proposal.voters).toEqual([{ userId: uid(9), username: null, avatarUrl: null }, { userId: uid(2), username: 'u2', avatarUrl: 'https://x/2.png' }])
  })

  it('a ballot nobody voted on stacks []', async () => {
    seedProposals()
    const detail = await detailRoute({ params: { id: P3 } })
    expect(detail.proposal.voters).toEqual([])
    expect(detail.votes).toEqual([])
  })
})
