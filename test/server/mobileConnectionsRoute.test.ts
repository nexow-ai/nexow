// @vitest-environment node
//
// GET /api/mobile/widgets/[id]/connections — the route half of the mobile
// frame's listing (the join itself is pinned in mobileConnections.test.ts).
//
// What must hold:
//   * an empty RLS read on an aal1 session whose account HAS a verified factor
//     is "hidden", not "none": 403 { stepUp: 'mfa' }, so the app asks for the
//     code instead of the frame saying "Connect OANDA";
//   * the same empty read with no factor, at aal2, or with an unreadable factor
//     list is the ordinary empty listing;
//   * the scope the route joins with includes the venues recorded on the head.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

const state = vi.hoisted(() => ({
  claims: { sub: 'user-1', aal: 'aal1' } as Record<string, unknown> | null,
  docs: [] as Array<{ doc_id: string, data: unknown }>,
  factors: [] as Array<{ status: string }>,
  factorsFail: false,
  embed: { id: 'w-1', code: "ctx.data.feed({ provider: 'finnhub' })", venues: ['oanda'] } as Record<string, unknown> | null,
  rows: [] as Array<{ name: string, ciphertext: string, iv: string, key_fingerprint: null }>
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    auth: {
      admin: {
        mfa: {
          listFactors: async () => (state.factorsFail
            ? { data: null, error: { message: 'gotrue unreachable' } }
            : { data: { factors: state.factors }, error: null })
        }
      }
    }
  })
}))

vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({
  requestUserId: async () => 'user-1',
  requestUserClaims: async () => state.claims,
  requestClient: async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: async () => ({ data: state.docs, error: null })
        })
      })
    })
  })
}))

vi.mock('~~/server/utils/widgetEmbed', () => ({
  assertSafeWidgetId: (id: string) => id,
  requireBearerToken: () => 'tok',
  readWidgetEmbed: async () => state.embed
}))

vi.mock('~~/server/utils/secretBox', () => ({
  cloudSecretsConfigured: () => true,
  decryptSecret: async (ciphertext: string) => ciphertext
}))

vi.mock('~~/server/utils/vaultRows', () => ({
  selectVaultRows: async () => state.rows
}))

type Handler = (event: unknown) => Promise<unknown>
let handler: Handler

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  handler = (await import('~~/server/api/mobile/widgets/[id]/connections.get')).default as unknown as Handler
})

beforeEach(() => {
  state.claims = { sub: 'user-1', aal: 'aal1' }
  state.docs = []
  state.factors = []
  state.factorsFail = false
  state.embed = { id: 'w-1', code: "ctx.data.feed({ provider: 'finnhub' })", venues: ['oanda'] }
  state.rows = []
})

function event() {
  return {
    path: '/api/mobile/widgets/w-1/connections',
    context: { params: { id: 'w-1' } },
    node: { req: { headers: {} }, res: { setHeader: () => {} } }
  }
}

async function refusal(): Promise<{ statusCode?: number, data?: unknown } | null> {
  try {
    await handler(event())
    return null
  } catch (e) {
    return e as { statusCode?: number, data?: unknown }
  }
}

describe('mobile connections route', () => {
  it('asks for the second factor when RLS hid the rows from an aal1 session', async () => {
    state.factors = [{ status: 'verified' }]
    const err = await refusal()
    expect(err?.statusCode).toBe(403)
    expect(err?.data).toEqual({ stepUp: 'mfa' })
  })

  it('an account without a verified factor gets the ordinary empty list', async () => {
    state.factors = [{ status: 'unverified' }]
    await expect(handler(event())).resolves.toEqual({ connections: [], undecryptable: [] })
  })

  it('an aal2 session gets the ordinary empty list', async () => {
    state.claims = { sub: 'user-1', aal: 'aal2' }
    state.factors = [{ status: 'verified' }]
    await expect(handler(event())).resolves.toEqual({ connections: [], undecryptable: [] })
  })

  it('an unreadable factor list does not invent a step-up', async () => {
    state.factorsFail = true
    await expect(handler(event())).resolves.toEqual({ connections: [], undecryptable: [] })
  })

  it('joins the venues recorded on the head alongside the literal ones', async () => {
    state.docs = [
      { doc_id: 'c-oanda', data: { id: 'c-oanda', venueId: 'oanda', hasCredentials: true } },
      { doc_id: 'c-fh', data: { id: 'c-fh', venueId: 'finnhub', hasCredentials: true } },
      { doc_id: 'c-kr', data: { id: 'c-kr', venueId: 'kraken', hasCredentials: true } }
    ]
    state.rows = [
      { name: 'connection:c-oanda', ciphertext: '{"apiKey":"o"}', iv: '', key_fingerprint: null },
      { name: 'connection:c-fh', ciphertext: '{"apiKey":"f"}', iv: '', key_fingerprint: null },
      { name: 'connection:c-kr', ciphertext: '{"apiKey":"k"}', iv: '', key_fingerprint: null }
    ]
    const res = await handler(event()) as { connections: Array<{ id: string, credentials: Record<string, string> }> }
    expect(res.connections.map((c) => c.id).sort()).toEqual(['c-fh', 'c-oanda'])
    expect(res.connections.find((c) => c.id === 'c-oanda')?.credentials).toEqual({ apiKey: 'o' })
  })
})
