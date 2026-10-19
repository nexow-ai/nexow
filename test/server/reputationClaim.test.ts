// @vitest-environment node
//
// POST /api/reputation/claim-rewards — the only path where a badge turns into
// spendable credits. Same harness shape as test/server/devices.test.ts: Nitro
// auto-imports on globalThis, `#supabase/server` mocked for auth, serviceRoleClient
// replaced by an in-memory PostgREST stand-in whose `claim_badge_rewards` is
// modelled on the plpgsql in 0147 (claim row + lot + balance, once per key).
//
// What is protected here is the money:
//   * the route pays what IT computes, from rows filtered to the CALLER — the
//     service role bypasses RLS, so the explicit user filters are the authorization;
//   * every earned (badge, tier) is paid once: a replay grants nothing;
//   * a stat the server cannot read floors to 0 and simply is not paid yet — it
//     never throws the whole claim away, and never over-pays;
//   * a ledger that cannot be read is a 503, not a silent "nothing owed".

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { LEGENDARY_REWARD_CREDITS, TIER_REWARD_CREDITS } from '~/utils/reputation'

type Row = Record<string, any>

const db = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  ctl: {
    /** null → the reputation_widgets_built RPC answers with an error. */
    widgetsBuilt: 0 as number | null,
    createdAt: null as string | null,
    /** Table whose SELECT answers with a PostgREST error. */
    selectError: null as string | null,
    rpcCalls: [] as Array<{ name: string; args: Row }>,
    seq: 0
  }
}))

const authState = vi.hoisted(() => ({
  user: { sub: 'user-1' } as Record<string, unknown> | null
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

// The mobile app claims with `Authorization: Bearer <token>` and no cookie.
const bearer = vi.hoisted(() => ({ tokens: {} as Record<string, string> }))
vi.mock('~~/server/utils/widgetEmbed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/widgetEmbed')>()),
  userIdFromBearerToken: async (token: string) => {
    const id = bearer.tokens[token]
    if (!id) throw createError({ statusCode: 401, statusMessage: 'Invalid mobile session token' })
    return id
  }
}))

vi.mock('~~/server/utils/supabaseService', () => {
  type Filter = { col: string; values: unknown[] }

  const rows = (table: string): Row[] => (db.tables[table] ??= [])

  /** A thenable query builder covering the subset of PostgREST the route (and the
   *  shared stat burst) uses. `.or('a.eq.X,b.eq.X')` becomes an any-of filter. */
  class Query {
    private filters: Filter[] = []
    private limitN: number | null = null
    private one = false

    constructor(private table: string) {}

    select() { return this }
    eq(col: string, value: unknown) { this.filters.push({ col, values: [value] }); return this }
    neq(col: string, value: unknown) { this.filters.push({ col: '__neq__', values: [{ col, value }] }); return this }
    or(expr: string) {
      const alternatives = expr.split(',').map((part) => {
        const [col, , value] = part.split('.')
        return { col: col!, value }
      })
      // any-of: model as one filter that passes when ANY column matches.
      this.filters.push({ col: '__or__', values: alternatives })
      return this
    }
    limit(n: number) { this.limitN = n; return this }
    maybeSingle() { this.one = true; return this }

    private matches(row: Row): boolean {
      return this.filters.every((f) => {
        if (f.col === '__or__') {
          return (f.values as Array<{ col: string; value: unknown }>).some((alt) => row[alt.col] === alt.value)
        }
        if (f.col === '__neq__') {
          const { col, value } = (f.values as Array<{ col: string; value: unknown }>)[0]!
          return row[col] !== value
        }
        return f.values.includes(row[f.col])
      })
    }

    private run() {
      if (db.ctl.selectError === this.table) {
        return { data: null, count: null, error: { message: 'Service Unavailable' } }
      }
      let out = rows(this.table).filter((r) => this.matches(r))
      if (this.limitN != null) out = out.slice(0, this.limitN)
      if (this.one) return { data: out[0] ?? null, error: null }
      return { data: out, count: out.length, error: null }
    }

    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      return Promise.resolve(this.run()).then(resolve, reject)
    }
  }

  /** claim_badge_rewards, as 0147 writes it: claim row + lot + balance, once per key. */
  function claimBadgeRewards(args: Row) {
    const userId = args.p_user_id as string
    const out: Row[] = []
    for (const reward of args.p_rewards as Row[]) {
      const claims = rows('badge_rewards')
      const existing = claims.find((c) => c.user_id === userId && c.badge_id === reward.badge && c.tier === reward.tier)
      if (existing) {
        out.push({ badge_id: reward.badge, tier: reward.tier, credits: existing.credits, granted: false, lot_id: existing.lot_id })
        continue
      }
      const lotId = `lot-${++db.ctl.seq}`
      rows('credit_lots').push({
        id: lotId,
        user_id: userId,
        source: 'reward',
        amount: reward.credits,
        remaining: reward.credits,
        priority: 30,
        expires_at: null,
        idempotency_key: `badge:${userId}:${reward.badge}:${reward.tier}`
      })
      const accounts = rows('credit_accounts')
      let account = accounts.find((a) => a.user_id === userId)
      if (!account) {
        account = { user_id: userId, balance: 0, held: 0 }
        accounts.push(account)
      }
      account.balance += reward.credits
      claims.push({ user_id: userId, badge_id: reward.badge, tier: reward.tier, credits: reward.credits, lot_id: lotId })
      out.push({ badge_id: reward.badge, tier: reward.tier, credits: reward.credits, granted: true, lot_id: lotId })
    }
    return { data: out, error: null }
  }

  return {
    serviceRoleClient: () => ({
      from: (table: string) => new Query(table),
      rpc: async (name: string, args: Row) => {
        db.ctl.rpcCalls.push({ name, args })
        if (name === 'reputation_widgets_built') {
          return db.ctl.widgetsBuilt == null
            ? { data: null, error: { message: 'boom' } }
            : { data: db.ctl.widgetsBuilt, error: null }
        }
        if (name === 'claim_badge_rewards') return claimBadgeRewards(args)
        throw new Error(`unexpected rpc ${name}`)
      },
      auth: {
        admin: {
          getUserById: async () => db.ctl.createdAt
            ? { data: { user: { created_at: db.ctl.createdAt } }, error: null }
            : { data: { user: null }, error: { message: 'not found' } }
        }
      }
    })
  }
})

// ---- Nitro auto-import shims ---------------------------------------------------

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
})

type Handler = (event: unknown) => Promise<any>
let claim: Handler

beforeAll(async () => {
  claim = (await import('~~/server/api/reputation/claim-rewards.post')).default as unknown as Handler
})

const DAY_MS = 86_400_000

function posts(userId: string, n: number): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    profile_id: userId,
    like_count: 0,
    comment_count: 0,
    created_at: `2026-07-01T12:00:${String(i).padStart(2, '0')}Z`
  }))
}

function lotsFor(userId: string): Row[] {
  return (db.tables.credit_lots ?? []).filter((lot) => lot.user_id === userId)
}

function balanceOf(userId: string): number {
  return (db.tables.credit_accounts ?? []).find((a) => a.user_id === userId)?.balance ?? 0
}

beforeEach(() => {
  db.tables = {}
  db.ctl.widgetsBuilt = 0
  db.ctl.createdAt = null
  db.ctl.selectError = null
  db.ctl.rpcCalls = []
  db.ctl.seq = 0
  authState.user = { sub: 'user-1' }
})

describe('POST /api/reputation/claim-rewards', () => {
  it('refuses a signed-out caller before touching the ledger', async () => {
    authState.user = null
    await expect(claim({})).rejects.toMatchObject({ statusCode: 401 })
    expect(db.ctl.rpcCalls).toHaveLength(0)
  })

  it('pays the mobile app\'s caller by its Bearer token, cookie or not', async () => {
    authState.user = null
    bearer.tokens = { 'phone-token': 'user-1' }
    db.tables.profile_posts = posts('user-1', 10)
    const res = await claim({ headers: new Headers({ authorization: 'Bearer phone-token' }), context: {} })
    expect(res.granted.length).toBeGreaterThan(0)
    expect(db.ctl.rpcCalls[0]?.args.p_user_id).toBe('user-1')
  })

  it('refuses a forged Bearer token even with a web session alongside', async () => {
    bearer.tokens = {}
    await expect(
      claim({ headers: new Headers({ authorization: 'Bearer forged' }), context: {} })
    ).rejects.toMatchObject({ statusCode: 401 })
    expect(db.ctl.rpcCalls).toHaveLength(0)
  })

  it('pays every earned (badge, tier) it computes for the caller, as reward lots', async () => {
    // 10 posts → Storyteller silver (bronze + silver owed); 40 days → Pioneer silver.
    db.tables.profile_posts = posts('user-1', 10)
    db.ctl.createdAt = new Date(Date.now() - 40 * DAY_MS).toISOString()

    const res = await claim({})

    const granted = res.granted.map((g: Row) => `${g.id}:${g.tier}:${g.credits}`).sort()
    expect(granted).toEqual([
      `pioneer:1:${TIER_REWARD_CREDITS[0]}`,
      `pioneer:2:${TIER_REWARD_CREDITS[1]}`,
      `storyteller:1:${TIER_REWARD_CREDITS[0]}`,
      `storyteller:2:${TIER_REWARD_CREDITS[1]}`
    ])
    const expectedTotal = 2 * (TIER_REWARD_CREDITS[0] + TIER_REWARD_CREDITS[1])
    expect(res.total).toBe(expectedTotal)
    expect(res.balance).toBe(expectedTotal)
    expect(res.available).toBe(expectedTotal)

    const lots = lotsFor('user-1')
    expect(lots).toHaveLength(4)
    expect(lots.every((lot) => lot.source === 'reward' && lot.priority === 30 && lot.expires_at === null)).toBe(true)
    expect(lots.map((lot) => lot.idempotency_key)).toContain('badge:user-1:storyteller:2')
  })

  it('pays nothing on a replay — every tier is a one-time grant', async () => {
    db.tables.profile_posts = posts('user-1', 10)
    const first = await claim({})
    expect(first.granted.length).toBeGreaterThan(0)
    const balanceAfterFirst = balanceOf('user-1')

    const second = await claim({})

    expect(second.granted).toEqual([])
    expect(second.total).toBe(0)
    expect(balanceOf('user-1')).toBe(balanceAfterFirst)
    expect(second.balance).toBe(balanceAfterFirst)
    expect(lotsFor('user-1')).toHaveLength(first.granted.length)
  })

  it('only pays what crossed since the last claim', async () => {
    db.tables.profile_posts = posts('user-1', 1) // bronze
    const first = await claim({})
    expect(first.granted.map((g: Row) => `${g.id}:${g.tier}`)).toEqual(['storyteller:1'])

    db.tables.profile_posts = posts('user-1', 50) // gold now
    const second = await claim({})

    expect(second.granted.map((g: Row) => `${g.id}:${g.tier}`).sort()).toEqual(['storyteller:2', 'storyteller:3'])
    expect(second.total).toBe(TIER_REWARD_CREDITS[1] + TIER_REWARD_CREDITS[2])
  })

  it('counts only the caller\'s rows — the service role bypasses RLS, the filters are the authorization', async () => {
    db.tables.profile_posts = [...posts('user-1', 1), ...posts('someone-else', 49)]
    db.tables.profile_follows = Array.from({ length: 1000 }, (_, i) => ({ follower_id: `f${i}`, following_id: 'someone-else' }))

    const res = await claim({})

    const ids = res.granted.map((g: Row) => `${g.id}:${g.tier}`)
    expect(ids).toEqual(['storyteller:1'])
    expect(ids).not.toContain('luminary:3')
    expect(lotsFor('someone-else')).toHaveLength(0)
  })

  it('reads built widgets through reputation_widgets_built, not the client\'s library', async () => {
    db.ctl.widgetsBuilt = 10 // Architect silver

    const res = await claim({})

    expect(db.ctl.rpcCalls.find((c) => c.name === 'reputation_widgets_built')?.args).toEqual({ p_user_id: 'user-1' })
    expect(res.granted.map((g: Row) => `${g.id}:${g.tier}`).sort()).toEqual(['architect:1', 'architect:2'])
  })

  it('floors a stat it cannot read to 0 — unpaid for now, never a failed claim', async () => {
    db.ctl.widgetsBuilt = null // RPC error
    db.tables.profile_posts = posts('user-1', 1)

    const res = await claim({})

    expect(res.granted.map((g: Row) => g.id)).toEqual(['storyteller'])
    expect(res.granted.map((g: Row) => g.id)).not.toContain('architect')
  })

  it('pays a legendary medal at its own price', async () => {
    db.tables.profile_follows = Array.from({ length: 1000 }, (_, i) => ({ follower_id: `f${i}`, following_id: 'user-1' }))

    const res = await claim({})

    const luminary = res.granted.find((g: Row) => g.id === 'luminary')
    expect(luminary).toMatchObject({ tier: 3, credits: LEGENDARY_REWARD_CREDITS })
    // …alongside the Magnet ladder the same followers cleared.
    expect(res.granted.map((g: Row) => `${g.id}:${g.tier}`)).toEqual(
      expect.arrayContaining(['magnet:1', 'magnet:2', 'magnet:3', 'luminary:3'])
    )
  })

  it('fails closed when the claim ledger cannot be read', async () => {
    db.tables.profile_posts = posts('user-1', 10)
    db.ctl.selectError = 'badge_rewards'

    await expect(claim({})).rejects.toMatchObject({ statusCode: 503 })
    expect(db.ctl.rpcCalls.find((c) => c.name === 'claim_badge_rewards')).toBeUndefined()
    expect(lotsFor('user-1')).toHaveLength(0)
  })

  it('makes no claim call at all when nothing is owed', async () => {
    const res = await claim({})
    expect(res).toMatchObject({ granted: [], total: 0, balance: 0, available: 0 })
    expect(db.ctl.rpcCalls.find((c) => c.name === 'claim_badge_rewards')).toBeUndefined()
  })
})
