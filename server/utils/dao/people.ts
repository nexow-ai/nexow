// GET /api/dao/people's logic: the members behind the votes, ranked, with their
// streaks and badges. The ranking is pure (peopleDraft → finishPeople) so it is unit
// testable; loadPeople is the bounded reads around it.
//
// A "person" is one member row that is still linked. Votes are matched to them by
// voter_id (a person keeps their votes across a wallet switch), or by wallet for the
// rare member row whose profile is gone (user_id null).

import type { Db } from './db'
import { failOn } from './db'
import { profiles, type ProfileFace } from './views'
import type { DaoBadge, DaoPeople, DaoPerson } from '../../../app/dao/types'

export const LEADERBOARD_SIZE = 50
export const ACTIVE_TODAY_SIZE = 12
/** The first members ever linked are its founders (unlinked rows included). */
export const FOUNDER_COUNT = 10
const DAY_MS = 86_400_000

const MEMBER_ROWS = 10_000
const VOTE_ROWS = 20_000
const BALLOT_ROWS = 5_000

export interface PeopleMemberRow {
  user_id: string | null
  wallet: string
  level: string
  minted_weight: number | null
  linked_at: string
  unlinked_at: string | null
  is_council: boolean
}

export interface PeopleVoteRow {
  voter_id: string | null
  proposal_id: string
  wallet: string
  created_at: string
}

/** A proposal that reached voting. author_id is optional: without it no one gets the
 *  proposer badge. */
export interface PeopleBallotRow {
  id: string
  state: string
  voting_at: string | null
  author_id?: string | null
}

export interface PeopleRows {
  members: PeopleMemberRow[]
  votes: PeopleVoteRow[]
  ballots: PeopleBallotRow[]
}

/** A ranked person before profiles are attached. */
export type RankedPerson = Omit<DaoPerson, 'username' | 'displayName' | 'avatarUrl'>

export interface PeopleDraft {
  leaderboard: RankedPerson[]
  activeToday: RankedPerson[]
  activeTodayCount: number
  members: number
}

const memberKey = (m: PeopleMemberRow) => m.user_id ?? `wallet:${m.wallet}`
const voteKey = (v: PeopleVoteRow) => v.voter_id ?? `wallet:${v.wallet}`
const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : Number.NaN)

/** Ballots voted on in a row, newest first. `ballots` must be newest voting_at first.
 *  Only ballots that opened after they joined count; one still open that they haven't
 *  voted on yet is skipped (they can still vote), anything else they missed ends it. */
export function streakOf(ballots: PeopleBallotRow[], linkedAt: string, voted: Set<string>): number {
  const since = time(linkedAt)
  let streak = 0
  for (const b of ballots) {
    if (time(b.voting_at) < since) break
    if (voted.has(b.id)) streak++
    else if (b.state === 'voting') continue
    else break
  }
  return streak
}

interface VoteStats {
  count: number
  last: string | null
  proposals: Set<string>
}

export function peopleDraft(rows: PeopleRows, now: number): PeopleDraft {
  const stats = new Map<string, VoteStats>()
  for (const v of rows.votes) {
    const key = voteKey(v)
    const s = stats.get(key) ?? { count: 0, last: null, proposals: new Set<string>() }
    s.count++
    s.proposals.add(v.proposal_id)
    if (!s.last || time(v.created_at) > time(s.last)) s.last = v.created_at
    stats.set(key, s)
  }

  const ballots = rows.ballots
    .filter(b => b.voting_at)
    .sort((a, b) => time(b.voting_at) - time(a.voting_at))

  const founders = new Set<string>()
  const byLinkedAt = [...rows.members].sort((a, b) => time(a.linked_at) - time(b.linked_at) || a.wallet.localeCompare(b.wallet))
  for (const m of byLinkedAt) {
    if (founders.size >= FOUNDER_COUNT) break
    founders.add(memberKey(m))
  }

  const proposers = new Set(ballots.map(b => b.author_id).filter((id): id is string => !!id))

  const ranked = rows.members
    .filter(m => !m.unlinked_at)
    .map((m) => {
      const key = memberKey(m)
      const s = stats.get(key)
      return {
        key,
        person: {
          userId: m.user_id,
          wallet: m.wallet,
          level: m.level,
          weight: Number(m.minted_weight ?? 0),
          isCouncil: !!m.is_council,
          votes: s?.count ?? 0,
          streak: streakOf(ballots, m.linked_at, s?.proposals ?? new Set()),
          lastVotedAt: s?.last ?? null,
          linkedAt: m.linked_at,
          badges: [] as DaoBadge[]
        }
      }
    })
    .sort((a, b) =>
      b.person.weight - a.person.weight
      || b.person.votes - a.person.votes
      || time(a.person.linkedAt) - time(b.person.linkedAt)
      || a.person.wallet.localeCompare(b.person.wallet))

  ranked.forEach(({ key, person }, i) => {
    const badges: DaoBadge[] = []
    if (founders.has(key)) badges.push('founder')
    if (person.isCouncil) badges.push('council')
    if (person.streak >= 3) badges.push('streak3')
    if (person.streak >= 10) badges.push('streak10')
    if (person.votes >= 10) badges.push('voter10')
    if (person.votes >= 50) badges.push('voter50')
    if (person.userId && proposers.has(person.userId)) badges.push('proposer')
    if (i < 3 && person.weight > 0) badges.push('top3')
    person.badges = badges
  })

  const people = ranked.map(r => r.person)
  const since = now - DAY_MS
  const today = people
    .filter(p => time(p.lastVotedAt) >= since)
    .sort((a, b) => time(b.lastVotedAt) - time(a.lastVotedAt))

  return {
    leaderboard: people.slice(0, LEADERBOARD_SIZE),
    activeToday: today.slice(0, ACTIVE_TODAY_SIZE),
    activeTodayCount: today.length,
    members: people.length
  }
}

/** The profile ids a draft needs (leaderboard + active today). */
export function draftUserIds(draft: PeopleDraft): string[] {
  return [...new Set([...draft.leaderboard, ...draft.activeToday].map(p => p.userId).filter((id): id is string => !!id))]
}

export function finishPeople(draft: PeopleDraft, people: Map<string, ProfileFace>): DaoPeople {
  const dress = (p: RankedPerson): DaoPerson => {
    const face = p.userId ? people.get(p.userId) : undefined
    return {
      ...p,
      username: face?.username ?? null,
      displayName: face?.displayName ?? null,
      avatarUrl: face?.avatarUrl ?? null,
      badges: [...p.badges]
    }
  }
  return {
    leaderboard: draft.leaderboard.map(dress),
    activeToday: draft.activeToday.map(dress),
    activeTodayCount: draft.activeTodayCount,
    members: draft.members
  }
}

export function buildPeople(rows: PeopleRows, people: Map<string, ProfileFace>, now: number): DaoPeople {
  return finishPeople(peopleDraft(rows, now), people)
}

/** The bounded reads behind GET /api/dao/people, then one profiles read for exactly
 *  the people it returns. Each read is ordered so a cap only drops what matters
 *  least: members oldest first (founders stay in), votes and ballots newest first
 *  (today's activity and streaks stay right). */
export async function loadPeople(db: Db, now = Date.now()): Promise<DaoPeople> {
  const [members, votes, ballots] = await Promise.all([
    db.from('dao_members')
      .select('user_id, wallet, level, minted_weight, linked_at, unlinked_at, is_council')
      .order('linked_at', { ascending: true })
      .limit(MEMBER_ROWS),
    db.from('dao_votes')
      .select('voter_id, proposal_id, wallet, created_at')
      .eq('status', 'confirmed')
      .order('created_at', { ascending: false })
      .limit(VOTE_ROWS),
    db.from('dao_proposals')
      .select('id, state, voting_at, author_id')
      .not('voting_at', 'is', null)
      .order('voting_at', { ascending: false })
      .limit(BALLOT_ROWS)
  ])
  failOn(members.error, 'people members')
  failOn(votes.error, 'people votes')
  failOn(ballots.error, 'people ballots')

  const draft = peopleDraft({
    members: (members.data ?? []) as PeopleMemberRow[],
    votes: (votes.data ?? []) as PeopleVoteRow[],
    ballots: (ballots.data ?? []) as PeopleBallotRow[]
  }, now)
  return finishPeople(draft, await profiles(db, draftUserIds(draft)))
}
