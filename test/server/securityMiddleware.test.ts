// @vitest-environment node
//
// The two guards that run on every authenticated request: the trusted-country
// location guard (1.ipblock, alongside the deny list) and the vault step-up
// (2.vaultstepup).
//
// These are the teeth of the paid controls, so the behaviour pinned here is the
// behaviour someone is buying:
//
//   * a country outside the list is refused on EVERY route, not just the heartbeat;
//   * an unplaceable address is allowed (a VPN is not evidence of an intruder);
//   * a lapsed plan stops the guard, rather than leaving an ex-subscriber locked out;
//   * a refused country still leaves ONE way back in — the policy route on a session
//     that has cleared the second factor;
//   * the vault refuses an aal1 session when step-up is on, and only then.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler, getRequestHeader, getRequestIP } from 'h3'

const authState = vi.hoisted(() => ({
  user: { sub: 'user-1', aal: 'aal1' } as Record<string, unknown> | null
}))

const dbState = vi.hoisted(() => ({
  plan: { plan_key: 'sponsor', subscription_status: 'active' } as Record<string, unknown> | null,
  policy: null as Record<string, unknown> | null,
  factors: [{ id: 'f1', status: 'verified' }] as Array<Record<string, unknown>>,
  factorsFail: false,
  fail: false,
  reads: 0
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    auth: {
      admin: {
        mfa: {
          listFactors: async () => (dbState.factorsFail
            ? { data: null, error: { message: 'gotrue unreachable' } }
            : { data: { factors: dbState.factors }, error: null })
        }
      }
    },
    from: (table: string) => ({
      select: () => ({
        eq: (_col: string, _v: unknown) => {
          const result = () => {
            dbState.reads += 1
            if (dbState.fail) return { data: null, error: { message: 'connection reset' } }
            if (table === 'user_ip_blocks') return { data: [], error: null }
            if (table === 'credit_accounts') return { data: dbState.plan, error: null }
            if (table === 'user_security_policy') return { data: dbState.policy, error: null }
            throw new Error(`unexpected table ${table}`)
          }
          // user_ip_blocks awaits the eq() directly; the others chain maybeSingle().
          const thenable = {
            maybeSingle: async () => result(),
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
              Promise.resolve(result()).then(res, rej)
          }
          return thenable
        }
      })
    })
  })
}))

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getRequestHeader = getRequestHeader
  g.getRequestIP = getRequestIP
})

type Handler = (event: unknown) => Promise<unknown>
let connectionGuards: Handler
let vaultStepUp: Handler
let resetPolicyCache: () => void
let resetIpBlockCache: () => void

beforeAll(async () => {
  connectionGuards = (await import('~~/server/middleware/1.ipblock')).default as unknown as Handler
  vaultStepUp = (await import('~~/server/middleware/2.vaultstepup')).default as unknown as Handler
  resetPolicyCache = (await import('~~/server/utils/securityPolicyCache')).resetSecurityPolicyCache
  resetIpBlockCache = (await import('~~/server/utils/ipBlockCache')).resetIpBlockCache
})

const AUTH_COOKIE = 'sb-abcdefg-auth-token=eyJhbGciOi...; other=1'

function request(path: string, country?: string, cookie: string | null = AUTH_COOKIE) {
  const headers: Record<string, string> = { 'cf-connecting-ip': '203.0.113.9' }
  if (cookie) headers.cookie = cookie
  return {
    path,
    node: { req: { headers, socket: { remoteAddress: '203.0.113.9' } } },
    context: country ? { cloudflare: { request: { cf: { country } } } } : {}
  } as unknown
}

beforeEach(() => {
  resetPolicyCache()
  resetIpBlockCache()
  authState.user = { sub: 'user-1', aal: 'aal1' }
  dbState.plan = { plan_key: 'sponsor', subscription_status: 'active' }
  dbState.policy = null
  dbState.factors = [{ id: 'f1', status: 'verified' }]
  dbState.factorsFail = false
  dbState.fail = false
  dbState.reads = 0
})

describe('the location guard, on every authenticated request', () => {
  beforeEach(() => {
    dbState.policy = {
      alerts_enabled: false,
      allowed_countries: ['ES'],
      require_mfa_for_vault: false
    }
  })

  it('lets a trusted country through', async () => {
    await expect(connectionGuards(request('/api/widgets/generate', 'ES'))).resolves.toBeUndefined()
  })

  it('refuses an untrusted country on a route with nothing to do with devices', async () => {
    await expect(connectionGuards(request('/api/widgets/generate', 'CN'))).rejects.toMatchObject({
      statusCode: 403,
      data: { blocked: true, reason: 'country', rule: 'CN' }
    })
  })

  it('allows an address the edge cannot place', async () => {
    await expect(connectionGuards(request('/api/widgets/generate'))).resolves.toBeUndefined()
  })

  it('stops enforcing when the plan lapses', async () => {
    dbState.plan = { plan_key: 'sponsor', subscription_status: 'canceled' }
    await expect(connectionGuards(request('/api/widgets/generate', 'CN'))).resolves.toBeUndefined()
  })

  it('stops enforcing for an account that never paid', async () => {
    dbState.plan = { plan_key: 'free', subscription_status: null }
    await expect(connectionGuards(request('/api/widgets/generate', 'CN'))).resolves.toBeUndefined()
  })

  it('keeps ONE way back in: the Security surface on a stepped-up session', async () => {
    // Without this an unplanned trip would be a permanent lockout, which is why
    // arming the guard requires a second factor in the first place.
    for (const path of ['/api/security/policy', '/api/security/overview']) {
      await expect(connectionGuards(request(path, 'CN'))).rejects.toMatchObject({ statusCode: 403 })
    }
    authState.user = { sub: 'user-1', aal: 'aal2' }
    // Both halves: the read is part of the escape hatch, because editing the
    // trusted list blind is not a usable way back in.
    for (const path of ['/api/security/policy', '/api/security/overview']) {
      await expect(connectionGuards(request(path, 'CN'))).resolves.toBeUndefined()
    }
  })

  it('does not let a stepped-up session past the guard on any OTHER route', async () => {
    authState.user = { sub: 'user-1', aal: 'aal2' }
    await expect(connectionGuards(request('/api/vault/list', 'CN'))).rejects.toMatchObject({
      statusCode: 403,
      data: { reason: 'country' }
    })
  })

  it('fails OPEN when the policy cannot be read', async () => {
    dbState.fail = true
    await expect(connectionGuards(request('/api/widgets/generate', 'CN'))).resolves.toBeUndefined()
  })

  it('does no work for anonymous traffic', async () => {
    await expect(connectionGuards(request('/api/widgets/generate', 'CN', null))).resolves.toBeUndefined()
    expect(dbState.reads).toBe(0)
  })
})

describe('vault step-up', () => {
  it('refuses an aal1 session when the account demands a second factor', async () => {
    dbState.policy = { alerts_enabled: false, allowed_countries: [], require_mfa_for_vault: true }
    for (const path of [
      '/api/vault/list',
      '/api/vault/set',
      '/api/vault/delete',
      // The mobile frame's own listing decrypts the same secrets.
      '/api/mobile/widgets/w-1/connections'
    ]) {
      await expect(vaultStepUp(request(path))).rejects.toMatchObject({
        statusCode: 403,
        data: { stepUp: 'mfa' }
      })
    }
  })

  it('tells an account whose factor is GONE to enrol, not to verify', async () => {
    // The live path that produces this: a recovery code removes the factor while
    // step-up stays armed. "Verify your authenticator app" is then advice nobody
    // can follow — the way out is to set a new factor up.
    dbState.policy = { alerts_enabled: false, allowed_countries: [], require_mfa_for_vault: true }
    dbState.factors = []
    await expect(vaultStepUp(request('/api/vault/list'))).rejects.toMatchObject({
      statusCode: 403,
      data: { stepUp: 'enrol' }
    })
  })

  it('assumes the factor is still there when GoTrue cannot be reached', async () => {
    // Guessing "enrol" here would tell someone holding a working authenticator to
    // throw it away. The refusal stands either way; only the advice differs.
    dbState.policy = { alerts_enabled: false, allowed_countries: [], require_mfa_for_vault: true }
    dbState.factorsFail = true
    await expect(vaultStepUp(request('/api/vault/list'))).rejects.toMatchObject({
      statusCode: 403,
      data: { stepUp: 'mfa' }
    })
  })

  it('lets a stepped-up session through', async () => {
    dbState.policy = { alerts_enabled: false, allowed_countries: [], require_mfa_for_vault: true }
    authState.user = { sub: 'user-1', aal: 'aal2' }
    await expect(vaultStepUp(request('/api/vault/list'))).resolves.toBeUndefined()
    // An aal2 session must not even cost a policy read.
    expect(dbState.reads).toBe(0)
  })

  it('does nothing when the account has not asked for it', async () => {
    dbState.policy = { alerts_enabled: false, allowed_countries: [], require_mfa_for_vault: false }
    await expect(vaultStepUp(request('/api/vault/list'))).resolves.toBeUndefined()
  })

  it('stops demanding a factor once the plan lapses', async () => {
    // Otherwise an ex-Sponsor with no authenticator could never read their own keys.
    dbState.plan = { plan_key: 'free', subscription_status: null }
    dbState.policy = { alerts_enabled: false, allowed_countries: [], require_mfa_for_vault: true }
    await expect(vaultStepUp(request('/api/vault/list'))).resolves.toBeUndefined()
  })

  it('leaves the vault health probe alone', async () => {
    dbState.policy = { alerts_enabled: false, allowed_countries: [], require_mfa_for_vault: true }
    await expect(vaultStepUp(request('/api/vault/health'))).resolves.toBeUndefined()
    await expect(vaultStepUp(request('/api/widgets/generate'))).resolves.toBeUndefined()
  })

  it('fails OPEN when the policy cannot be read', async () => {
    dbState.fail = true
    await expect(vaultStepUp(request('/api/vault/list'))).resolves.toBeUndefined()
  })
})
