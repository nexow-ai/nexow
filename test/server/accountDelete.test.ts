// @vitest-environment node
//
// server/api/account/delete.post.ts — real account deletion.
//
// The route is irreversible, so these tests hold the properties that make it
// safe to expose:
//
//   * WHO. No session → 401. A session that has not proven itself recently →
//     403 before anything is touched: `reauth` without a second factor,
//     `stepUp: 'mfa'` with one (aal2 AND a fresh factor).
//   * WHAT ORDER. Stripe first — an account must never be erased while it can
//     still be charged — then the phones (a number and a device at two providers
//     that no cascade releases, torn down while the rows still name them), then
//     Storage, then the anonymizing RPC, then the auth user, then a log row that
//     names nobody.
//   * FAILING IN THE RIGHT DIRECTION. A Stripe error stops everything: nothing
//     else is deleted. A phone still releasing stops before any data goes. A
//     Storage error stops before the auth user goes.
//   * IDEMPOTENCY. A retry after a success answers success without touching
//     anything; a retry after a partial failure finishes the job without
//     billing twice.
//
// Harness: the security.test.ts shape — Nitro auto-imports on globalThis, the
// service-role client and Stripe replaced by in-memory stand-ins that record
// every call in one ordered log.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import {
  ACCOUNT_REAUTH_WINDOW_SECONDS,
  accountDeletionConfirmed,
  accountReauthDemand,
  freshestAuthenticationAt
} from '~~/server/utils/accountDeletion'

type Row = Record<string, any>

const USER = '11111111-1111-4111-8111-111111111111'
const CUSTOMER = 'cus_test_1'
const NOW = () => Math.floor(Date.now() / 1000)

const state = vi.hoisted(() => ({
  /** Every outside effect, in order. */
  log: [] as string[],
  claims: null as Record<string, unknown> | null,
  claimsThrow: false,
  authUser: null as Row | null,
  authLookupError: null as Row | null,
  factors: [] as { id: string; status: string }[],
  deleteUserError: null as Row | null,
  tables: {
    profiles: [] as Row[],
    credit_accounts: [] as Row[],
    account_deletion_log: [] as Row[]
  } as { profiles: Row[]; credit_accounts: Row[]; account_deletion_log: Row[] } & Record<string, Row[]>,
  storage: [] as { bucket_id: string; name: string }[],
  failStorageRemove: false,
  /** What the phones step answers: phones still releasing, or a throw. */
  phonesRemaining: 0,
  failPhones: false,
  failRpc: new Set<string>(),
  stripe: {
    subscriptions: [] as { id: string; status: string }[],
    customerExists: true,
    failList: false,
    getStripeCalls: 0
  }
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => {
    if (state.claimsThrow) throw new Error('Auth session missing')
    return state.claims
  }),
  serverSupabaseClient: vi.fn()
}))

vi.mock('~~/server/utils/supabaseService', () => {
  class Query {
    private filters: { col: string; value: unknown }[] = []
    private one = false
    constructor(private table: string, private op: 'select' | 'update' | 'insert', private payload?: Row) {}
    select() { return this }
    eq(col: string, value: unknown) { this.filters.push({ col, value }); return this }
    maybeSingle() { this.one = true; return this }
    private run() {
      const rows = state.tables[this.table] ?? (state.tables[this.table] = [])
      const hit = rows.filter((r) => this.filters.every((f) => r[f.col] === f.value))
      if (this.op === 'insert') {
        state.log.push(`insert:${this.table}`)
        rows.push({ ...(this.payload as Row) })
        return { data: null, error: null }
      }
      if (this.op === 'update') {
        for (const r of hit) Object.assign(r, this.payload)
        return { data: null, error: null }
      }
      return { data: this.one ? (hit[0] ?? null) : hit, error: null }
    }
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      return Promise.resolve(this.run()).then(resolve, reject)
    }
  }

  return {
    serviceRoleClient: () => ({
      from: (table: string) => ({
        select: () => new Query(table, 'select'),
        update: (payload: Row) => new Query(table, 'update', payload),
        insert: (payload: Row) => new Query(table, 'insert', payload)
      }),
      rpc: async (fn: string, args: Row) => {
        if (state.failRpc.has(fn)) return { data: null, error: { message: `${fn} exploded` } }
        if (fn === 'account_storage_objects') {
          state.log.push('storage:list')
          return { data: state.storage.slice(0, args.p_limit), error: null }
        }
        if (fn === 'prepare_account_deletion') {
          state.log.push('rpc:prepare_account_deletion')
          return { data: { unpaidOrders: 0, payoutHandles: 0 }, error: null }
        }
        throw new Error(`unexpected rpc ${fn}`)
      },
      storage: {
        from: (bucket: string) => ({
          remove: async (paths: string[]) => {
            state.log.push(`storage:remove:${bucket}:${paths.length}`)
            if (state.failStorageRemove) return { data: null, error: { message: 'storage down' } }
            state.storage = state.storage.filter((o) => !(o.bucket_id === bucket && paths.includes(o.name)))
            return { data: [], error: null }
          }
        })
      },
      auth: {
        admin: {
          getUserById: async (id: string) => {
            state.log.push('auth:getUser')
            if (state.authLookupError) return { data: { user: null }, error: state.authLookupError }
            if (!state.authUser || state.authUser.id !== id) {
              return { data: { user: null }, error: { status: 404, code: 'user_not_found', message: 'User not found' } }
            }
            return { data: { user: state.authUser }, error: null }
          },
          deleteUser: async (id: string) => {
            state.log.push('auth:deleteUser')
            if (state.deleteUserError) return { data: null, error: state.deleteUserError }
            if (state.authUser?.id === id) state.authUser = null
            return { data: {}, error: null }
          },
          mfa: {
            listFactors: async () => ({ data: { factors: state.factors }, error: null })
          }
        }
      }
    })
  }
})

vi.mock('~~/server/utils/billing/stripe', () => ({
  getStripe: () => {
    state.stripe.getStripeCalls++
    const missing = () => Object.assign(new Error('No such customer'), { code: 'resource_missing' })
    return {
      subscriptions: {
        list: async (params: { customer: string }) => {
          state.log.push('stripe:subscriptions.list')
          if (state.stripe.failList) throw Object.assign(new Error('Stripe is down'), { code: 'api_error' })
          if (!state.stripe.customerExists || params.customer !== CUSTOMER) throw missing()
          return { data: state.stripe.subscriptions }
        },
        cancel: async (id: string, opts: Row) => {
          state.log.push(`stripe:subscriptions.cancel:${id}:${opts.prorate === false ? 'noprorate' : 'prorate'}`)
          const sub = state.stripe.subscriptions.find((s) => s.id === id)
          if (sub) sub.status = 'canceled'
          return sub
        }
      },
      customers: {
        del: async (id: string) => {
          state.log.push('stripe:customers.del')
          if (!state.stripe.customerExists || id !== CUSTOMER) throw missing()
          state.stripe.customerExists = false
          return { id, deleted: true }
        }
      }
    }
  }
}))

// The phones step at its seam: teardownAccountPhones' own logic is
// test/server/phonesTeardown.test.ts's.
vi.mock('~~/server/utils/phones/teardown', () => ({
  teardownAccountPhones: vi.fn(async () => {
    state.log.push('phones:teardown')
    if (state.failPhones) throw new Error('phones read: down')
    return state.phonesRemaining
  })
}))

let requestBody: unknown = null

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => requestBody)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

type Handler = (event: unknown) => Promise<any>
let route: Handler

beforeAll(async () => {
  route = (await import('~~/server/api/account/delete.post')).default as unknown as Handler
})

function freshClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sub: USER,
    aal: 'aal1',
    amr: [{ method: 'password', timestamp: NOW() - 60 }],
    ...overrides
  }
}

async function call(opts: { body?: unknown; bearer?: boolean } = {}) {
  requestBody = opts.body === undefined ? { confirm: 'DELETE' } : opts.body
  const headers = new Headers(opts.bearer ? { authorization: 'Bearer x' } : {})
  return route({ headers })
}

/** The HTTP status and `data` a route call threw. */
async function refusal(run: Promise<unknown>): Promise<{ status?: number; data?: any }> {
  try {
    await run
  } catch (e) {
    const err = e as { statusCode?: number; data?: unknown }
    return { status: err.statusCode, data: err.data }
  }
  throw new Error('expected the route to refuse')
}

/** Only the effects that change something outside this request. */
function mutations(): string[] {
  return state.log.filter((l) => !l.startsWith('auth:getUser') && l !== 'storage:list')
}

beforeEach(() => {
  state.log = []
  state.claims = freshClaims()
  state.claimsThrow = false
  state.authUser = { id: USER, last_sign_in_at: new Date().toISOString() }
  state.authLookupError = null
  state.factors = []
  state.deleteUserError = null
  state.tables = {
    profiles: [{ id: USER, username: 'alice' }],
    credit_accounts: [{ user_id: USER, stripe_customer_id: CUSTOMER }],
    account_deletion_log: []
  }
  state.storage = [
    { bucket_id: 'avatars', name: `${USER}/avatar-1.png` },
    // Ordered by bucket, as account_storage_objects answers.
    { bucket_id: 'dm-media', name: `dm/${USER}_22222222-2222-4222-8222-222222222222/${USER}/a.jpg` },
    { bucket_id: 'profile-posts', name: `${USER}/p1/0.png` },
    { bucket_id: 'profile-posts', name: `${USER}/p1/1.png` }
  ]
  state.failStorageRemove = false
  state.phonesRemaining = 0
  state.failPhones = false
  state.failRpc = new Set()
  state.stripe = {
    subscriptions: [
      { id: 'sub_live', status: 'active' },
      { id: 'sub_old', status: 'canceled' }
    ],
    customerExists: true,
    failList: false,
    getStripeCalls: 0
  }
})

// ───────────────────────────────── auth ─────────────────────────────────────

describe('who may delete', () => {
  it('refuses a request with no session (401) and touches nothing', async () => {
    state.claims = null
    expect((await refusal(call())).status).toBe(401)
    expect(state.log).toEqual([])
  })

  it('refuses an unreadable session (401) rather than a 500', async () => {
    state.claimsThrow = true
    expect((await refusal(call())).status).toBe(401)
    expect(state.log).toEqual([])
  })

  it('asks a password account to sign in again when its last sign-in is stale (403 reauth)', async () => {
    state.claims = freshClaims({ amr: [{ method: 'password', timestamp: NOW() - ACCOUNT_REAUTH_WINDOW_SECONDS - 5 }] })
    const res = await refusal(call())
    expect(res.status).toBe(403)
    expect(res.data).toEqual({ reauth: true })
    expect(mutations()).toEqual([])
    expect(state.stripe.getStripeCalls).toBe(0)
  })

  it('asks an MFA account for its code while the session is aal1 (403 stepUp)', async () => {
    state.factors = [{ id: 'f1', status: 'verified' }]
    const res = await refusal(call())
    expect(res.status).toBe(403)
    expect(res.data).toEqual({ stepUp: 'mfa' })
    expect(mutations()).toEqual([])
  })

  it('asks an MFA account again when its aal2 is older than the window', async () => {
    state.factors = [{ id: 'f1', status: 'verified' }]
    const stale = NOW() - ACCOUNT_REAUTH_WINDOW_SECONDS - 60
    state.claims = freshClaims({
      aal: 'aal2',
      amr: [{ method: 'totp', timestamp: stale }, { method: 'password', timestamp: stale - 10 }]
    })
    expect((await refusal(call())).data).toEqual({ stepUp: 'mfa' })
  })

  it('lets an MFA account through once the code was entered just now', async () => {
    state.factors = [{ id: 'f1', status: 'verified' }, { id: 'f0', status: 'unverified' }]
    state.claims = freshClaims({
      aal: 'aal2',
      amr: [{ method: 'totp', timestamp: NOW() - 30 }, { method: 'password', timestamp: NOW() - 7200 }]
    })
    await expect(call()).resolves.toEqual({ deleted: true })
    expect(state.tables.account_deletion_log[0]?.second_factor).toBe(true)
  })

  it('ignores an unverified factor: enrolment debris is not a second factor', async () => {
    state.factors = [{ id: 'f0', status: 'unverified' }]
    await expect(call()).resolves.toEqual({ deleted: true })
  })
})

describe('typed confirmation', () => {
  it('refuses a missing or wrong confirmation (400) before anything is touched', async () => {
    for (const body of [{}, { confirm: 'delete' }, { confirm: '@bob' }, null]) {
      state.log = []
      const res = await refusal(call({ body }))
      expect(res.status).toBe(400)
      expect(mutations()).toEqual([])
    }
  })

  it('accepts the account\'s own @username, in any case', async () => {
    await expect(call({ body: { confirm: '@Alice' } })).resolves.toEqual({ deleted: true })
  })
})

// ───────────────────────────────── steps ────────────────────────────────────

describe('the deletion', () => {
  it('runs billing → phones → storage → data → auth user → log, in that order', async () => {
    await expect(call()).resolves.toEqual({ deleted: true })

    expect(mutations()).toEqual([
      'stripe:subscriptions.list',
      // Only the live subscription is cancelled, at once and without proration.
      'stripe:subscriptions.cancel:sub_live:noprorate',
      'stripe:customers.del',
      'phones:teardown',
      'storage:remove:avatars:1',
      'storage:remove:dm-media:1',
      'storage:remove:profile-posts:2',
      'rpc:prepare_account_deletion',
      'auth:deleteUser',
      'insert:account_deletion_log'
    ])
    expect(state.storage).toEqual([])
    expect(state.authUser).toBeNull()
  })

  it('logs the deletion without anything that identifies the person', async () => {
    await call()
    const row = state.tables.account_deletion_log[0]
    expect(row).toEqual({
      surface: 'web',
      second_factor: false,
      subscriptions_cancelled: 1,
      stripe_customer_removed: true,
      storage_objects_removed: 4
    })
    expect(JSON.stringify(row)).not.toContain(USER)
    expect(JSON.stringify(row)).not.toContain(CUSTOMER)
  })

  it('needs no Stripe at all for an account that never paid', async () => {
    state.tables.credit_accounts = [{ user_id: USER, stripe_customer_id: null }]
    await expect(call()).resolves.toEqual({ deleted: true })
    expect(state.stripe.getStripeCalls).toBe(0)
    expect(state.log.some((l) => l.startsWith('stripe:'))).toBe(false)
  })

  it('stops at a Stripe failure: nothing else is deleted (502 billing)', async () => {
    state.stripe.failList = true
    const res = await refusal(call())
    expect(res.status).toBe(502)
    expect(res.data).toEqual({ step: 'billing' })
    expect(mutations()).toEqual(['stripe:subscriptions.list'])
    expect(state.storage).toHaveLength(4)
    expect(state.authUser).not.toBeNull()
    // The customer pointer stays, so the retry tries Stripe again.
    expect(state.tables.credit_accounts[0]?.stripe_customer_id).toBe(CUSTOMER)
  })

  it('treats a customer Stripe no longer knows as already done', async () => {
    state.stripe.customerExists = false
    await expect(call()).resolves.toEqual({ deleted: true })
    expect(state.tables.account_deletion_log[0]?.stripe_customer_removed).toBe(false)
  })

  it('stops while a phone is still releasing: no data goes (502 phones)', async () => {
    state.phonesRemaining = 1
    const res = await refusal(call())
    expect(res.status).toBe(502)
    expect(res.data).toEqual({ step: 'phones' })
    expect(mutations()).toEqual([
      'stripe:subscriptions.list',
      'stripe:subscriptions.cancel:sub_live:noprorate',
      'stripe:customers.del',
      'phones:teardown'
    ])
    expect(state.storage).toHaveLength(4)
    expect(state.authUser).not.toBeNull()
  })

  it('stops when the phones cannot even be read (502 phones)', async () => {
    state.failPhones = true
    const res = await refusal(call())
    expect(res.data).toEqual({ step: 'phones' })
    expect(state.log).not.toContain('rpc:prepare_account_deletion')
  })

  it('stops at a Storage failure before the auth user goes (502 storage)', async () => {
    state.failStorageRemove = true
    const res = await refusal(call())
    expect(res.status).toBe(502)
    expect(res.data).toEqual({ step: 'storage' })
    expect(state.log).not.toContain('auth:deleteUser')
    expect(state.log).not.toContain('rpc:prepare_account_deletion')
  })

  it('stops when the data step fails (502 data)', async () => {
    state.failRpc.add('prepare_account_deletion')
    const res = await refusal(call())
    expect(res.data).toEqual({ step: 'data' })
    expect(state.log).not.toContain('auth:deleteUser')
  })

  it('reports a failed auth deletion (502 account) and writes no log row', async () => {
    state.deleteUserError = { status: 500, message: 'Database error deleting user' }
    const res = await refusal(call())
    expect(res.data).toEqual({ step: 'account' })
    expect(state.tables.account_deletion_log).toEqual([])
  })
})

// ────────────────────────────── idempotency ─────────────────────────────────

describe('idempotency', () => {
  it('answers success, touching nothing, when the account is already gone', async () => {
    await call()
    state.log = []
    await expect(call({ body: {} })).resolves.toEqual({ deleted: true, alreadyDeleted: true })
    expect(state.log).toEqual(['auth:getUser'])
  })

  it('finishes after a partial failure without billing twice', async () => {
    state.failStorageRemove = true
    await refusal(call())
    expect(state.stripe.customerExists).toBe(false)

    state.failStorageRemove = false
    state.log = []
    await expect(call()).resolves.toEqual({ deleted: true })
    // The customer id was cleared once Stripe confirmed: the retry never calls it.
    expect(state.log.some((l) => l.startsWith('stripe:'))).toBe(false)
    expect(state.storage).toEqual([])
    expect(state.authUser).toBeNull()
  })

  it('finishes once the phones are gone, without billing twice', async () => {
    state.phonesRemaining = 1
    await refusal(call())

    state.phonesRemaining = 0
    state.log = []
    await expect(call()).resolves.toEqual({ deleted: true })
    expect(state.log.some((l) => l.startsWith('stripe:'))).toBe(false)
    expect(mutations()[0]).toBe('phones:teardown')
    expect(state.authUser).toBeNull()
  })

  it('accepts "user not found" from deleteUser as done', async () => {
    state.deleteUserError = { status: 404, code: 'user_not_found', message: 'User not found' }
    await expect(call()).resolves.toEqual({ deleted: true })
  })
})

// ─────────────────────────────── the rules ──────────────────────────────────

describe('re-verification rule', () => {
  const now = 1_800_000_000

  it('reads the newest amr timestamp, whatever the method', () => {
    expect(freshestAuthenticationAt({ amr: [{ method: 'password', timestamp: 10 }, { method: 'totp', timestamp: 20 }] } as never)).toBe(20)
    expect(freshestAuthenticationAt({ amr: ['pwd'] } as never)).toBeNull()
    expect(freshestAuthenticationAt({} as never)).toBeNull()
    expect(freshestAuthenticationAt(null)).toBeNull()
  })

  it('falls back to last_sign_in_at only when the token carries no amr', () => {
    const lastSignInAt = new Date((now - 60) * 1000).toISOString()
    expect(accountReauthDemand({} as never, { hasVerifiedFactor: false, lastSignInAt, nowSeconds: now })).toBeNull()
    expect(accountReauthDemand({ amr: [{ method: 'password', timestamp: now - 3600 }] } as never, {
      hasVerifiedFactor: false,
      lastSignInAt,
      nowSeconds: now
    })).toEqual({ reauth: true })
  })

  it('treats an undatable session as stale', () => {
    expect(accountReauthDemand({} as never, { hasVerifiedFactor: false, nowSeconds: now })).toEqual({ reauth: true })
    expect(accountReauthDemand(null, { hasVerifiedFactor: true, nowSeconds: now })).toEqual({ stepUp: 'mfa' })
  })

  it('holds the window edge inclusive', () => {
    const at = { amr: [{ method: 'password', timestamp: now - ACCOUNT_REAUTH_WINDOW_SECONDS }] } as never
    expect(accountReauthDemand(at, { hasVerifiedFactor: false, nowSeconds: now })).toBeNull()
  })
})

describe('confirmation rule', () => {
  it('takes DELETE exactly, or the @username in any case', () => {
    expect(accountDeletionConfirmed('DELETE', null)).toBe(true)
    expect(accountDeletionConfirmed('  DELETE ', 'alice')).toBe(true)
    expect(accountDeletionConfirmed('delete', 'alice')).toBe(false)
    expect(accountDeletionConfirmed('@ALICE', 'alice')).toBe(true)
    expect(accountDeletionConfirmed('alice', 'alice')).toBe(false)
    expect(accountDeletionConfirmed('@', null)).toBe(false)
    expect(accountDeletionConfirmed(42, 'alice')).toBe(false)
  })
})
