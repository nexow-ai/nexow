// @vitest-environment node
//
// The Settings → Security server surface, end to end against an in-memory stand-in
// for PostgREST + the GoTrue admin MFA API (same harness shape as
// test/server/devices.test.ts).
//
// What these cover is the part that makes the feature a security control rather
// than a toggle:
//
//   * ENTITLEMENT is decided on the server. A free account is refused (402), and a
//     LAPSED subscription stops the guard being enforced without the user touching
//     anything — the direction nobody tests and the one that locks people out.
//   * The location guard cannot be armed into a lockout: no second factor → 409,
//     and arming it from a country you left off the list → 409 naming that country.
//   * A recovery code is single-use, is compared by hash, and REMOVES the factors
//     rather than granting anything.
//   * The activity log is only written for an entitled account that asked for it.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler, getRequestHeader, getRequestIP } from 'h3'
import { guardScope, MAX_BODY_BYTES, RATE_RULES } from '~~/server/utils/requestGuards'
import {
  effectivePolicy,
  entitledTo,
  SECURITY_FEATURE_TIER
} from '~~/server/utils/securityRows'
import { hashRecoveryCode, normalizeRecoveryCode } from '~/utils/security/securityContract'

// ---- in-memory database -------------------------------------------------------

type Row = Record<string, any>

const db = vi.hoisted(() => ({
  tables: {
    profiles: [] as Row[],
    credit_accounts: [] as Row[],
    user_devices: [] as Row[],
    user_device_logins: [] as Row[],
    user_ip_blocks: [] as Row[],
    user_security_policy: [] as Row[],
    user_security_events: [] as Row[],
    user_mfa_recovery_codes: [] as Row[]
  },
  seq: 0
}))

/** Concrete keys rather than Record<string, Row[]>: under
 *  noUncheckedIndexedAccess a string index is `Row[] | undefined`, which would put
 *  a `?.` or a `!` on every assertion in this file. The dynamic lookups inside the
 *  fake client cast to this at their single boundary instead. */
type TableName = keyof typeof db.tables

/** The account's factors, as the GoTrue admin API would report them. */
const mfaState = vi.hoisted(() => ({
  factors: [] as { id: string; status: string; friendly_name?: string }[],
  deleted: [] as string[]
}))

const authState = vi.hoisted(() => ({
  user: { sub: 'user-1', aal: 'aal2', session_id: 'sess-a' } as Record<string, unknown> | null
}))

/** Stands in for the cluster-wide counter (migration 0100) so the recovery route's
 *  real budget path runs here rather than silently falling back in-process. */
const rateState = vi.hoisted(() => ({
  buckets: new Map<string, { count: number; resetAt: number }>(),
  pruned: 0,
  fail: false
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

vi.mock('~~/server/utils/supabaseService', () => {
  type Filter = { kind: 'eq' | 'neq' | 'is' | 'in'; col: string; value: unknown }

  class Query {
    private filters: Filter[] = []
    private selected = false
    private one: 'single' | 'maybe' | null = null
    private headOnly = false
    private counting = false
    private limitN: number | null = null
    private sortBy: { col: string; asc: boolean } | null = null

    constructor(
      private table: string,
      private op: 'select' | 'insert' | 'update' | 'upsert' | 'delete',
      private payload?: Row | Row[],
      private conflict?: string[]
    ) {}

    eq(col: string, value: unknown) { this.filters.push({ kind: 'eq', col, value }); return this }
    neq(col: string, value: unknown) { this.filters.push({ kind: 'neq', col, value }); return this }
    is(col: string, value: unknown) { this.filters.push({ kind: 'is', col, value }); return this }
    in(col: string, value: unknown[]) { this.filters.push({ kind: 'in', col, value }); return this }
    select(_cols?: string, opts?: { count?: string; head?: boolean }) {
      this.selected = true
      if (opts?.count) this.counting = true
      if (opts?.head) this.headOnly = true
      return this
    }
    single() { this.one = 'single'; this.selected = true; return this }
    maybeSingle() { this.one = 'maybe'; this.selected = true; return this }
    limit(n: number) { this.limitN = n; return this }
    order(col: string, opts?: { ascending?: boolean }) {
      this.sortBy = { col, asc: opts?.ascending !== false }
      return this
    }

    private rows(): Row[] {
      const name = this.table as TableName
      return db.tables[name] ?? (db.tables[name] = [])
    }

    private matches(row: Row): boolean {
      return this.filters.every((f) => {
        if (f.kind === 'eq') return row[f.col] === f.value
        if (f.kind === 'neq') return row[f.col] !== f.value
        if (f.kind === 'is') return (row[f.col] ?? null) === f.value
        return Array.isArray(f.value) && f.value.includes(row[f.col])
      })
    }

    private shape(list: Row[]) {
      let out = [...list]
      if (this.sortBy) {
        const { col, asc } = this.sortBy
        out.sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (asc ? 1 : -1))
      }
      if (this.limitN != null) out = out.slice(0, this.limitN)
      if (this.counting) return { data: this.headOnly ? null : out, error: null, count: out.length }
      if (this.one === 'single') {
        return out.length === 1
          ? { data: out[0], error: null }
          : { data: null, error: { message: 'expected exactly one row' } }
      }
      if (this.one === 'maybe') return { data: out[0] ?? null, error: null }
      return { data: out, error: null }
    }

    private run() {
      const rows = this.rows()
      switch (this.op) {
        case 'select':
          return this.shape(rows.filter((r) => this.matches(r)))
        case 'insert': {
          const incoming = Array.isArray(this.payload) ? this.payload : [this.payload as Row]
          const added = incoming.map((r) => ({ id: `row-${++db.seq}`, created_at: NOW, occurred_at: NOW, ...r }))
          rows.push(...added)
          return this.selected ? this.shape(added) : { data: null, error: null }
        }
        case 'upsert': {
          const row = this.payload as Row
          const keys = this.conflict ?? []
          const found = rows.find((r) => keys.every((k) => r[k] === row[k]))
          if (found) {
            Object.assign(found, row)
            return this.selected ? this.shape([found]) : { data: null, error: null }
          }
          const added = { id: `row-${++db.seq}`, created_at: NOW, ...row }
          rows.push(added)
          return this.selected ? this.shape([added]) : { data: null, error: null }
        }
        case 'update': {
          const hit = rows.filter((r) => this.matches(r))
          for (const r of hit) Object.assign(r, this.payload)
          return this.selected ? this.shape(hit) : { data: null, error: null }
        }
        case 'delete': {
          const hit = rows.filter((r) => this.matches(r))
          db.tables[this.table as TableName] = rows.filter((r) => !hit.includes(r))
          return this.selected ? this.shape(hit) : { data: null, error: null }
        }
      }
    }

    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      try {
        return Promise.resolve(this.run()).then(resolve, reject)
      } catch (e) {
        return Promise.reject(e).then(resolve, reject)
      }
    }
  }

  const NOW = '2026-07-29T10:00:00.000Z'

  /** The same fixed-window arithmetic hit_rate_limit() does in SQL. */
  function hitBucket(args: Record<string, unknown> | undefined) {
    const bucket = String(args?.p_bucket)
    const limit = Number(args?.p_limit)
    const windowMs = Number(args?.p_window_ms)
    const now = Date.now()
    const entry = rateState.buckets.get(bucket)
    const fresh = !entry || now >= entry.resetAt
    const next = fresh
      ? { count: 1, resetAt: now + windowMs }
      : { count: Math.min(entry.count + 1, limit + 1), resetAt: entry.resetAt }
    rateState.buckets.set(bucket, next)
    return {
      data: [{
        allowed: next.count <= limit,
        remaining: Math.max(0, limit - next.count),
        reset_at: new Date(next.resetAt).toISOString()
      }],
      error: null
    }
  }

  return {
    serviceRoleClient: () => ({
      rpc: async (fn: string, args?: Record<string, unknown>) => {
        if (rateState.fail) return { data: null, error: { message: 'connection reset' } }
        if (fn === 'prune_rate_limits') { rateState.pruned += 1; return { data: 0, error: null } }
        if (fn === 'hit_rate_limit') return hitBucket(args)
        throw new Error(`unexpected rpc ${fn}`)
      },
      from: (table: string) => ({
        select: (cols?: string, opts?: { count?: string; head?: boolean }) =>
          new Query(table, 'select').select(cols, opts),
        insert: (payload: Row | Row[]) => new Query(table, 'insert', payload),
        update: (payload: Row) => new Query(table, 'update', payload),
        upsert: (payload: Row, opts?: { onConflict?: string }) =>
          new Query(table, 'upsert', payload, opts?.onConflict?.split(',')),
        delete: () => new Query(table, 'delete')
      }),
      auth: {
        admin: {
          getUserById: async () => ({ data: { user: { updated_at: new Date().toISOString() } }, error: null }),
          mfa: {
            listFactors: async () => ({ data: { factors: mfaState.factors }, error: null }),
            deleteFactor: async ({ id }: { id: string }) => {
              mfaState.deleted.push(id)
              mfaState.factors = mfaState.factors.filter((f) => f.id !== id)
              return { data: { id }, error: null }
            }
          }
        }
      }
    })
  }
})

// ---- Nitro auto-import shims ---------------------------------------------------

let bodyToReturn: unknown

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getRequestHeader = getRequestHeader
  g.getRequestIP = getRequestIP
  g.readBody = vi.fn(async () => bodyToReturn)
})

type Handler = (event: unknown) => Promise<any>
let overview: Handler
let savePolicy: Handler
let reportEvent: Handler
let generateCodes: Handler
let spendCode: Handler
let heartbeat: Handler
let invalidatePolicyCache: (userId: string) => void

beforeAll(async () => {
  overview = (await import('~~/server/api/security/overview.get')).default as unknown as Handler
  savePolicy = (await import('~~/server/api/security/policy.post')).default as unknown as Handler
  reportEvent = (await import('~~/server/api/security/event.post')).default as unknown as Handler
  generateCodes = (await import('~~/server/api/auth/mfa/recovery.post')).default as unknown as Handler
  spendCode = (await import('~~/server/api/auth/mfa/recover.post')).default as unknown as Handler
  heartbeat = (await import('~~/server/api/devices/heartbeat.post')).default as unknown as Handler
  invalidatePolicyCache = (await import('~~/server/utils/securityPolicyCache')).invalidateSecurityPolicy
})

const DEVICE_KEY = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'

/** An event carrying a client IP and (optionally) the edge's country, the way
 *  Cloudflare delivers them. */
function eventFrom(ip = '203.0.113.9', country?: string) {
  return {
    node: { req: { headers: { 'cf-connecting-ip': ip }, socket: { remoteAddress: ip } } },
    context: country ? { cloudflare: { request: { cf: { country } } } } : {}
  } as unknown
}

async function post(handler: Handler, body: unknown, country?: string) {
  bodyToReturn = body
  return handler(eventFrom('203.0.113.9', country))
}

function setPlan(plan: string, status = 'active') {
  db.tables.credit_accounts = [{ user_id: 'user-1', plan_key: plan, subscription_status: status }]
  invalidatePolicyCache('user-1')
}

beforeEach(() => {
  for (const key of Object.keys(db.tables) as TableName[]) db.tables[key] = []
  db.seq = 0
  db.tables.profiles.push({ id: 'user-1', storage_mode: 'cloud' })
  setPlan('free', null as unknown as string)
  authState.user = { sub: 'user-1', aal: 'aal2', session_id: 'sess-a' }
  mfaState.factors = [{ id: 'factor-1', status: 'verified', friendly_name: 'Nexow' }]
  mfaState.deleted = []
  rateState.buckets.clear()
  rateState.pruned = 0
  rateState.fail = false
  bodyToReturn = undefined
})

// ---------------------------------------------------------------------------

describe('guard scope', () => {
  it('routes the security + MFA-recovery paths through their own budget', () => {
    expect(guardScope('/api/security/policy')).toBe('security')
    expect(guardScope('/api/security/overview')).toBe('security')
    // The recovery routes live under /api/auth/ but must NOT inherit the
    // email-lookup budget that prefix is sized for.
    expect(guardScope('/api/auth/mfa/recover')).toBe('security')
    expect(guardScope('/api/auth/exists')).toBe('auth')
    expect(RATE_RULES.security.limit).toBeGreaterThan(0)
    expect(MAX_BODY_BYTES.security).toBeGreaterThan(0)
  })
})

describe('entitlement is decided on the server', () => {
  it('refuses each paid control to a free account, by name', async () => {
    await expect(post(savePolicy, { alertsEnabled: true })).rejects.toMatchObject({ statusCode: 402 })
    await expect(post(savePolicy, { requireMfaForVault: true })).rejects.toMatchObject({ statusCode: 402 })
    await expect(post(savePolicy, { allowedCountries: ['ES'] })).rejects.toMatchObject({ statusCode: 402 })
    expect(db.tables.user_security_policy).toHaveLength(0)
  })

  it('lets Supporter buy alerts but not the Sponsor guards', async () => {
    setPlan('supporter')
    await expect(post(savePolicy, { alertsEnabled: true })).resolves.toMatchObject({
      policy: { alertsEnabled: true }
    })
    await expect(post(savePolicy, { allowedCountries: ['ES'] })).rejects.toMatchObject({ statusCode: 402 })
  })

  it('stops enforcing a Sponsor guard the moment the plan lapses', () => {
    // The stored policy is a record of what someone ASKED for; what runs is that
    // policy intersected with the tier they have today. A guard that keeps
    // refusing connections after you stop paying is a hostage situation.
    const stored = { alertsEnabled: true, allowedCountries: ['ES'], requireMfaForVault: true }
    expect(effectivePolicy(stored, 'sponsor')).toEqual(stored)
    expect(effectivePolicy(stored, 'supporter')).toEqual({
      alertsEnabled: true,
      allowedCountries: [],
      requireMfaForVault: false
    })
    expect(effectivePolicy(stored, 'free')).toEqual({
      alertsEnabled: false,
      allowedCountries: [],
      requireMfaForVault: false
    })
  })

  it('prices each feature exactly once, in one table', () => {
    expect(SECURITY_FEATURE_TIER.alerts).toBe('supporter')
    expect(SECURITY_FEATURE_TIER.locationGuard).toBe('sponsor')
    expect(SECURITY_FEATURE_TIER.vaultMfa).toBe('sponsor')
    expect(entitledTo('supporter', 'alerts')).toBe(true)
    expect(entitledTo('supporter', 'locationGuard')).toBe(false)
    // Sponsor is a superset of Supporter, never an alternative to it.
    expect(entitledTo('sponsor', 'alerts')).toBe(true)
  })
})

describe('the location guard cannot be armed into a lockout', () => {
  beforeEach(() => setPlan('sponsor'))

  it('refuses to arm without a second factor to step up with', async () => {
    mfaState.factors = []
    await expect(post(savePolicy, { allowedCountries: ['ES'] }, 'ES')).rejects.toMatchObject({
      statusCode: 409,
      data: { needsMfa: true }
    })
  })

  it('refuses a list that excludes the country the caller is connecting from', async () => {
    await expect(post(savePolicy, { allowedCountries: ['US'] }, 'ES')).rejects.toMatchObject({
      statusCode: 409,
      data: { lockout: true, country: 'ES' }
    })
    expect(db.tables.user_security_policy).toHaveLength(0)
  })

  it('arms when the caller is inside the list', async () => {
    const res = await post(savePolicy, { allowedCountries: ['es', 'US', 'ES'] }, 'ES')
    expect(res.policy.allowedCountries).toEqual(['ES', 'US'])
  })

  it('always allows DISARMING, from anywhere', async () => {
    await post(savePolicy, { allowedCountries: ['ES'] }, 'ES')
    const res = await post(savePolicy, { allowedCountries: [] }, 'CN')
    expect(res.policy.allowedCountries).toEqual([])
  })

  it('rejects a request past the country cap instead of silently truncating it', async () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26))
    )
    await expect(post(savePolicy, { allowedCountries: many }, 'AA')).rejects.toMatchObject({ statusCode: 413 })
  })
})

describe('the heartbeat enforces the location guard', () => {
  beforeEach(async () => {
    setPlan('sponsor')
    await post(savePolicy, { allowedCountries: ['ES'] }, 'ES')
  })

  it('lets a device in a trusted country check in', async () => {
    bodyToReturn = { deviceKey: DEVICE_KEY }
    const res = await heartbeat(eventFrom('203.0.113.9', 'ES'))
    expect(res.revoked).toBe(false)
  })

  it('refuses, revokes and records a device connecting from elsewhere', async () => {
    bodyToReturn = { deviceKey: DEVICE_KEY }
    await heartbeat(eventFrom('203.0.113.9', 'ES'))

    bodyToReturn = { deviceKey: DEVICE_KEY }
    await expect(heartbeat(eventFrom('198.51.100.4', 'CN'))).rejects.toMatchObject({
      statusCode: 403,
      data: { blocked: true, reason: 'country', rule: 'CN' }
    })
    expect(db.tables.user_devices[0]!.revoked_reason).toBe('ip_blocked')
    expect(db.tables.user_device_logins.some((l) => l.kind === 'blocked')).toBe(true)
  })

  it('lets an UNPLACEABLE address through — a VPN is not evidence of an intruder', async () => {
    bodyToReturn = { deviceKey: DEVICE_KEY }
    await expect(heartbeat(eventFrom('198.51.100.4'))).resolves.toMatchObject({ revoked: false })
  })
})

describe('the activity log', () => {
  it('stores nothing for an account that is not entitled', async () => {
    setPlan('free', null as unknown as string)
    bodyToReturn = { deviceKey: DEVICE_KEY }
    await heartbeat(eventFrom('203.0.113.9', 'ES'))
    expect(db.tables.user_security_events).toHaveLength(0)
  })

  it('stores nothing for an entitled account that has not switched alerts on', async () => {
    setPlan('supporter')
    bodyToReturn = { deviceKey: DEVICE_KEY }
    await heartbeat(eventFrom('203.0.113.9', 'ES'))
    expect(db.tables.user_security_events).toHaveLength(0)
  })

  it('records a new device once alerts are on', async () => {
    setPlan('supporter')
    await post(savePolicy, { alertsEnabled: true })
    bodyToReturn = { deviceKey: DEVICE_KEY, browser: 'Chrome', platform: 'macos' }
    await heartbeat(eventFrom('203.0.113.9', 'ES'))

    const kinds = db.tables.user_security_events.map((e) => e.kind)
    expect(kinds).toContain('new_device')
    const row = db.tables.user_security_events.find((e) => e.kind === 'new_device')!
    expect(row.subject).toContain('Chrome')
    expect(row.severity).toBe('warning')
  })

  it('only records a self-reported MFA change the admin API agrees with', async () => {
    setPlan('supporter')
    await post(savePolicy, { alertsEnabled: true })
    db.tables.user_security_events = []

    // The account HAS a verified factor, so "I just turned it off" is a lie.
    await expect(post(reportEvent, { kind: 'mfa_disabled' })).resolves.toEqual({ recorded: false })
    expect(db.tables.user_security_events).toHaveLength(0)

    await expect(post(reportEvent, { kind: 'mfa_enabled' })).resolves.toEqual({ recorded: true })
    expect(db.tables.user_security_events.map((e) => e.kind)).toContain('mfa_enabled')
  })

  it('refuses a kind the browser is not allowed to report at all', async () => {
    await expect(post(reportEvent, { kind: 'blocked_country' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(post(reportEvent, { kind: 'nonsense' })).rejects.toMatchObject({ statusCode: 400 })
  })
})

describe('recovery codes', () => {
  it('needs a session that has already cleared the second factor', async () => {
    authState.user = { sub: 'user-1', aal: 'aal1' }
    await expect(post(generateCodes, {})).rejects.toMatchObject({ statusCode: 403 })
    expect(db.tables.user_mfa_recovery_codes).toHaveLength(0)
  })

  it('needs a factor to be worth recovering', async () => {
    mfaState.factors = []
    await expect(post(generateCodes, {})).rejects.toMatchObject({ statusCode: 409 })
  })

  it('returns plaintext once and stores only hashes', async () => {
    const { codes } = await post(generateCodes, {})
    expect(codes).toHaveLength(10)
    expect(db.tables.user_mfa_recovery_codes).toHaveLength(10)

    const stored = db.tables.user_mfa_recovery_codes.map((r) => r.code_hash as string)
    for (const row of db.tables.user_mfa_recovery_codes) {
      expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/)
    }
    // Every returned code hashes to a row we hold...
    for (const code of codes as string[]) {
      expect(stored).toContain(await hashRecoveryCode(code))
    }
    // ...and none of the plaintext survives anywhere in the table.
    const dump = JSON.stringify(db.tables.user_mfa_recovery_codes)
    for (const code of codes as string[]) {
      expect(dump).not.toContain(normalizeRecoveryCode(code))
    }
  })

  it('retires the previous batch so the count is never a lie', async () => {
    await post(generateCodes, {})
    const firstBatch = db.tables.user_mfa_recovery_codes[0]!.batch_id
    await post(generateCodes, {})
    expect(db.tables.user_mfa_recovery_codes).toHaveLength(10)
    expect(db.tables.user_mfa_recovery_codes.some((r) => r.batch_id === firstBatch)).toBe(false)
  })

  it('spends a code once, removes the factors, and refuses a replay', async () => {
    const { codes } = await post(generateCodes, {})
    const code = codes[0]!

    const res = await post(spendCode, { code })
    expect(res).toMatchObject({ ok: true, removed: 1, remaining: 9 })
    expect(mfaState.deleted).toEqual(['factor-1'])
    expect(mfaState.factors).toHaveLength(0)

    await expect(post(spendCode, { code })).rejects.toMatchObject({ statusCode: 403 })
  })

  it('accepts the formatted spelling people copy off the screen', async () => {
    const { codes } = await post(generateCodes, {})
    // The response is already dashed; lowercase it the way a paste might.
    await expect(post(spendCode, { code: codes[0]!.toLowerCase() })).resolves.toMatchObject({ ok: true })
  })

  it('rejects a malformed code before it ever reaches the table', async () => {
    await post(generateCodes, {})
    await expect(post(spendCode, { code: 'nope' })).rejects.toMatchObject({ statusCode: 400 })
  })

  it('gives the same answer for a wrong code and an already-spent one', async () => {
    const { codes } = await post(generateCodes, {})
    await post(spendCode, { code: codes[0]! })
    const spent = await post(spendCode, { code: codes[0]! }).catch((e) => e)
    const wrong = await post(spendCode, { code: 'ABCDEFGHJK' }).catch((e) => e)
    // Distinguishing them would tell an attacker which guess was once real.
    expect(spent.statusCode).toBe(wrong.statusCode)
    expect(spent.statusMessage).toBe(wrong.statusMessage)
  })

  it('counts guesses in the SHARED store, so the budget does not multiply by instance', async () => {
    await post(generateCodes, {})
    for (let i = 0; i < 10; i++) {
      await post(spendCode, { code: 'ABCDEFGHJK' }).catch(() => {})
    }
    // Eleventh guess in the window: refused before the table is even consulted.
    await expect(post(spendCode, { code: 'ABCDEFGHJK' })).rejects.toMatchObject({
      statusCode: 429,
      data: { retryAfter: expect.any(Number) }
    })
    expect(rateState.buckets.get('mfa-recover:user-1')?.count).toBe(11)
  })

  it('keeps a ceiling even when the shared store is unreachable', async () => {
    // Failing open on the DB would be a free 10 guesses per outage; failing closed
    // would lock people out of recovery during one. The fallback does neither.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await post(generateCodes, {})
    rateState.fail = true
    for (let i = 0; i < 10; i++) {
      await post(spendCode, { code: 'ABCDEFGHJK' }).catch(() => {})
    }
    await expect(post(spendCode, { code: 'ABCDEFGHJK' })).rejects.toMatchObject({ statusCode: 429 })
    warn.mockRestore()
  })
})

describe('overview', () => {
  it('reports the SERVER\'s tier, the stored policy and the recovery count', async () => {
    setPlan('sponsor')
    await post(savePolicy, { alertsEnabled: true })
    const { codes } = await post(generateCodes, {})
    await post(spendCode, { code: codes[0]! })

    bodyToReturn = undefined
    const res = await overview(eventFrom())
    expect(res.tier).toBe('sponsor')
    expect(res.policy.alertsEnabled).toBe(true)
    expect(res.recovery).toMatchObject({ remaining: 9, total: 10 })
  })

  it('does not read a log a free account cannot have', async () => {
    db.tables.user_security_events.push({ id: 'e1', user_id: 'user-1', kind: 'new_device', severity: 'warning' })
    const res = await overview(eventFrom())
    expect(res.tier).toBe('free')
    expect(res.events).toEqual([])
  })
})
