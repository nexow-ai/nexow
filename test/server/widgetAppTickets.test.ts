// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'

// A small stand-in for the service-role client: one in-memory table with just the filters
// the ticket code uses, so "single use" and "expired" are checked by running them.
interface Row { [key: string]: unknown }

function fakeTable(rows: Row[]) {
  function query() {
    const filters: Array<(row: Row) => boolean> = []
    let patch: Row | null = null
    let removing = false
    let inserted: Row | null = null
    const run = () => {
      if (inserted) { rows.push({ id: `id-${rows.length}`, consumed_at: null, ...inserted }); return { data: null, error: null } }
      const matched = rows.filter((row) => filters.every((f) => f(row)))
      if (removing) { for (const row of matched) rows.splice(rows.indexOf(row), 1); return { data: null, error: null } }
      if (patch) for (const row of matched) Object.assign(row, patch)
      return { data: matched.map((row) => ({ ...row })), error: null }
    }
    const builder = {
      select: () => builder,
      insert(row: Row) { inserted = row; return builder },
      update(next: Row) { patch = next; return builder },
      delete() { removing = true; return builder },
      eq(key: string, value: unknown) { filters.push((row) => row[key] === value); return builder },
      is(key: string, value: unknown) { filters.push((row) => (row[key] ?? null) === value); return builder },
      gt(key: string, value: string) { filters.push((row) => String(row[key]) > value); return builder },
      lt(key: string, value: string) { filters.push((row) => String(row[key]) < value); return builder },
      async maybeSingle() { const { data } = run(); return { data: data?.[0] ?? null, error: null } },
      then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
        return Promise.resolve(run()).then(resolve, reject)
      }
    }
    return builder
  }
  return query
}

const mocks = vi.hoisted(() => ({
  service: vi.fn(),
  identity: vi.fn(),
  userId: vi.fn(),
  claims: vi.fn(),
  hides: vi.fn(),
  ipBlocks: vi.fn(),
  policy: vi.fn(),
  clientIp: vi.fn(),
  country: vi.fn(),
  alive: vi.fn()
}))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: mocks.service }))
vi.mock('~~/server/utils/widgetEmbed', async (original) => ({
  ...await original<typeof import('~~/server/utils/widgetEmbed')>(), readWidgetAppIdentity: mocks.identity
}))
vi.mock('~~/server/utils/requestUser', () => ({ requestLiveUserId: mocks.userId, requestUserClaims: mocks.claims }))
vi.mock('~~/server/utils/sessionAal', () => ({ secondFactorHidesRows: mocks.hides }))
vi.mock('~~/server/utils/ipBlockCache', () => ({ cachedIpBlocks: mocks.ipBlocks }))
vi.mock('~~/server/utils/securityPolicyCache', () => ({ cachedSecurityPolicy: mocks.policy }))
vi.mock('~~/server/utils/deviceGeo', () => ({ clientIp: mocks.clientIp, edgeCountryCode: mocks.country }))

import {
  WIDGET_APP_TICKET_TTL_MS,
  claimWidgetAppTicket,
  hashWidgetAppTicket,
  issueWidgetAppTicket,
  maskWidgetAppEmail,
  parseWidgetAppTicket,
  peekWidgetAppTicket,
  releaseWidgetAppTicket
} from '~~/server/utils/widgetAppTickets'
import issueHandler from '~~/server/api/widget-app/tickets/index.post'
import peekHandler from '~~/server/api/widget-app/tickets/peek.post'
import redeemHandler from '~~/server/api/widget-app/tickets/redeem.post'

let tickets: Row[]
let generateLink: ReturnType<typeof vi.fn>
let getUserById: ReturnType<typeof vi.fn>

function db() {
  return {
    from(table: string) {
      if (table === 'widget_app_tickets') return fakeTable(tickets)()
      throw new Error(`unexpected table ${table}`)
    },
    rpc: mocks.alive,
    auth: { admin: { getUserById, generateLink } }
  }
}

function post(body: unknown) {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = '/api/widget-app/tickets'
  req.headers['content-type'] = 'application/json'
  const ev = createEvent(req, new ServerResponse(req))
  // readBody reads this directly, so the test doesn't need a real stream.
  ;(ev.node.req as unknown as { body: string }).body = JSON.stringify(body)
  return ev
}

beforeEach(() => {
  vi.clearAllMocks()
  tickets = []
  getUserById = vi.fn().mockResolvedValue({ data: { user: { email: 'alex@example.com' } }, error: null })
  generateLink = vi.fn().mockResolvedValue({ data: { properties: { hashed_token: 'hash-1', verification_type: 'magiclink' } }, error: null })
  mocks.service.mockImplementation(db)
  mocks.identity.mockResolvedValue({ title: 'My chart', pwa: null, iconUrl: 'https://cdn.example/i.jpg' })
  mocks.userId.mockResolvedValue('owner-1')
  mocks.claims.mockResolvedValue({ sub: 'owner-1', aal: 'aal2', session_id: 'session-1' })
  mocks.alive.mockResolvedValue({ data: true, error: null })
  mocks.hides.mockResolvedValue(false)
  mocks.clientIp.mockReturnValue('203.0.113.9')
  mocks.ipBlocks.mockResolvedValue([])
  mocks.policy.mockResolvedValue({ policy: { allowedCountries: [] } })
  mocks.country.mockReturnValue('ES')
})

const NOW = Date.parse('2026-11-06T12:00:00Z')
const issue = (kind: 'same-device' | 'other-device' | 'launch' = 'same-device') =>
  issueWidgetAppTicket(db() as never, { userId: 'owner-1', widgetId: 'widget-123', kind, sessionId: 'session-1' }, NOW)

describe('ticket lifecycle', () => {
  it('stores only a hash, so reading the table yields nothing redeemable', async () => {
    const { ticket } = await issue()
    expect(tickets).toHaveLength(1)
    expect(JSON.stringify(tickets)).not.toContain(ticket)
    expect(tickets[0]!.token_hash).toBe(await hashWidgetAppTicket(ticket))
    expect(tickets[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('mints a value the format check accepts, and a fresh one every time', async () => {
    const a = await issue()
    const b = await issue()
    expect(parseWidgetAppTicket(a.ticket)).toBe(a.ticket)
    expect(a.ticket).not.toBe(b.ticket)
  })

  it.each(['same-device', 'other-device', 'launch'] as const)('gives a %s ticket its own lifetime', async (kind) => {
    const { expiresAt } = await issue(kind)
    expect(Date.parse(expiresAt) - NOW).toBe(WIDGET_APP_TICKET_TTL_MS[kind])
  })

  it('can be claimed once and only once', async () => {
    const { ticket } = await issue()
    expect(await claimWidgetAppTicket(db() as never, ticket, NOW)).toMatchObject({ user_id: 'owner-1', widget_id: 'widget-123' })
    expect(await claimWidgetAppTicket(db() as never, ticket, NOW)).toBeNull()
  })

  it('cannot be claimed after it expires', async () => {
    const { ticket } = await issue('same-device')
    expect(await claimWidgetAppTicket(db() as never, ticket, NOW + WIDGET_APP_TICKET_TTL_MS['same-device'] + 1)).toBeNull()
  })

  it('cannot be claimed with a wrong value', async () => {
    await issue()
    expect(await claimWidgetAppTicket(db() as never, 'x'.repeat(43), NOW)).toBeNull()
  })

  it('peeking does not use it up, and a spent ticket cannot be peeked', async () => {
    const { ticket } = await issue()
    expect(await peekWidgetAppTicket(db() as never, ticket, NOW)).not.toBeNull()
    expect(await peekWidgetAppTicket(db() as never, ticket, NOW)).not.toBeNull()
    await claimWidgetAppTicket(db() as never, ticket, NOW)
    expect(await peekWidgetAppTicket(db() as never, ticket, NOW)).toBeNull()
  })

  it('a released ticket works again, inside its original lifetime', async () => {
    const { ticket } = await issue()
    const claimed = await claimWidgetAppTicket(db() as never, ticket, NOW)
    await releaseWidgetAppTicket(db() as never, claimed!.id)
    expect(await claimWidgetAppTicket(db() as never, ticket, NOW)).not.toBeNull()
  })

  it('clears the owner\'s long-dead tickets when issuing, and no one else\'s', async () => {
    tickets.push({ id: 'old', user_id: 'owner-1', expires_at: '2026-01-01T00:00:00.000Z' })
    tickets.push({ id: 'other', user_id: 'someone', expires_at: '2026-01-01T00:00:00.000Z' })
    await issue()
    expect(tickets.map((t) => t.id)).toEqual(expect.arrayContaining(['other']))
    expect(tickets.map((t) => t.id)).not.toContain('old')
  })

  it.each([undefined, 1, '', 'short', 'has spaces in it and is long enough to pass', '../../etc/passwd/aaaaaaaaaaaaaaaaaaaaaaaa'])('refuses the malformed value %j', (value) => {
    expect(() => parseWidgetAppTicket(value)).toThrow()
  })

  it('masks the email enough to recognise, not to publish', () => {
    expect(maskWidgetAppEmail('alex@gmail.com')).toBe('a***@gmail.com')
    expect(maskWidgetAppEmail('a@b.co')).toBe('a***@b.co')
    expect(maskWidgetAppEmail('')).toBeNull()
    expect(maskWidgetAppEmail(null)).toBeNull()
  })
})

describe('POST /api/widget-app/tickets', () => {
  it('refuses a caller with no session', async () => {
    mocks.userId.mockResolvedValue(null)
    await expect(issueHandler(post({ widgetId: 'widget-123', kind: 'same-device' }))).rejects.toMatchObject({ statusCode: 401 })
    expect(tickets).toHaveLength(0)
  })

  it('refuses a session that still owes a second factor', async () => {
    mocks.hides.mockResolvedValue(true)
    await expect(issueHandler(post({ widgetId: 'widget-123', kind: 'same-device' })))
      .rejects.toMatchObject({ statusCode: 403, data: { stepUp: 'mfa' } })
    expect(tickets).toHaveLength(0)
  })

  it('refuses a widget that is not the caller\'s', async () => {
    mocks.identity.mockResolvedValue(null)
    await expect(issueHandler(post({ widgetId: 'widget-123', kind: 'same-device' }))).rejects.toMatchObject({ statusCode: 404 })
    expect(mocks.identity).toHaveBeenCalledWith(expect.anything(), 'owner-1', 'widget-123')
    expect(tickets).toHaveLength(0)
  })

  it('refuses an unknown kind, so a lifetime can\'t be chosen by the caller', async () => {
    await expect(issueHandler(post({ widgetId: 'widget-123', kind: 'forever' }))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('refuses a session it cannot tie the ticket to', async () => {
    mocks.claims.mockResolvedValue({ sub: 'owner-1', aal: 'aal2' })
    await expect(issueHandler(post({ widgetId: 'widget-123', kind: 'same-device' }))).rejects.toMatchObject({ statusCode: 401 })
    expect(tickets).toHaveLength(0)
  })

  it('ties the ticket to the session that made it', async () => {
    await issueHandler(post({ widgetId: 'widget-123', kind: 'same-device' }))
    expect(tickets[0]).toMatchObject({ session_id: 'session-1' })
  })

  it('returns a ticket for the caller\'s own widget', async () => {
    const result = await issueHandler(post({ widgetId: 'widget-123', kind: 'other-device' }))
    expect(result.ticket).toBeTruthy()
    expect(tickets[0]).toMatchObject({ user_id: 'owner-1', widget_id: 'widget-123', kind: 'other-device' })
  })
})

describe('POST /api/widget-app/tickets/peek', () => {
  it('shows what the link is for without using it up', async () => {
    const { ticket } = await issueWidgetAppTicket(db() as never, { userId: 'owner-1', widgetId: 'widget-123', kind: 'other-device', sessionId: 'session-1' })
    const result = await peekHandler(post({ ticket }))
    expect(result).toMatchObject({ widgetId: 'widget-123', title: 'My chart', account: 'a***@example.com', kind: 'other-device' })
    expect(JSON.stringify(result)).not.toContain('alex@example.com')
    expect(tickets[0]!.consumed_at).toBeNull()
  })

  it('answers 410 for a dead link', async () => {
    await expect(peekHandler(post({ ticket: 'x'.repeat(43) }))).rejects.toMatchObject({ statusCode: 410 })
  })
})

describe('POST /api/widget-app/tickets/redeem', () => {
  async function live(kind: 'same-device' | 'other-device' = 'same-device') {
    return (await issueWidgetAppTicket(db() as never, { userId: 'owner-1', widgetId: 'widget-123', kind, sessionId: 'session-1' })).ticket
  }

  it('returns the means to sign in as the ticket\'s owner', async () => {
    const result = await redeemHandler(post({ ticket: await live() }))
    expect(result).toEqual({ widgetId: 'widget-123', tokenHash: 'hash-1', type: 'magiclink' })
    expect(generateLink).toHaveBeenCalledWith({ type: 'magiclink', email: 'alex@example.com' })
    expect(tickets[0]!.consumed_at).not.toBeNull()
  })

  it('works exactly once', async () => {
    const ticket = await live()
    await redeemHandler(post({ ticket }))
    await expect(redeemHandler(post({ ticket }))).rejects.toMatchObject({ statusCode: 410 })
    expect(generateLink).toHaveBeenCalledOnce()
  })

  it('gives the same answer for a wrong ticket as for a spent one', async () => {
    const ticket = await live()
    await redeemHandler(post({ ticket }))
    const spent = await redeemHandler(post({ ticket })).catch((e) => e)
    const wrong = await redeemHandler(post({ ticket: 'y'.repeat(43) })).catch((e) => e)
    expect(wrong.statusCode).toBe(spent.statusCode)
    expect(wrong.statusMessage).toBe(spent.statusMessage)
  })

  it('dies with the session that made it, so signing out everywhere ends its links', async () => {
    mocks.alive.mockResolvedValue({ data: false, error: null })
    await expect(redeemHandler(post({ ticket: await live() }))).rejects.toMatchObject({ statusCode: 410 })
    expect(mocks.alive).toHaveBeenCalledWith('widget_app_session_alive', { p_session: 'session-1' })
    expect(generateLink).not.toHaveBeenCalled()
  })

  it('fails closed when it cannot tell whether that session is alive', async () => {
    mocks.alive.mockResolvedValue({ data: null, error: new Error('down') })
    await expect(redeemHandler(post({ ticket: await live() }))).rejects.toMatchObject({ statusCode: 502 })
    expect(generateLink).not.toHaveBeenCalled()
  })

  it('refuses an address the owner blocked, whatever the link says', async () => {
    mocks.ipBlocks.mockResolvedValue([{ ip: '203.0.113.9' }])
    await expect(redeemHandler(post({ ticket: await live() })))
      .rejects.toMatchObject({ statusCode: 403, data: { blocked: true, reason: 'ip' } })
    expect(generateLink).not.toHaveBeenCalled()
  })

  it('refuses a country outside the owner\'s trusted list', async () => {
    mocks.policy.mockResolvedValue({ policy: { allowedCountries: ['FR'] } })
    await expect(redeemHandler(post({ ticket: await live() })))
      .rejects.toMatchObject({ statusCode: 403, data: { blocked: true, reason: 'country' } })
    expect(generateLink).not.toHaveBeenCalled()
  })

  it('gives the link back when the failure was ours', async () => {
    const ticket = await live()
    generateLink.mockResolvedValueOnce({ data: null, error: new Error('outage') })
    await expect(redeemHandler(post({ ticket }))).rejects.toMatchObject({ statusCode: 502 })
    expect(tickets[0]!.consumed_at).toBeNull()
    await expect(redeemHandler(post({ ticket }))).resolves.toMatchObject({ tokenHash: 'hash-1' })
  })

  it('falls back to the sign-in form for an account with no email', async () => {
    getUserById.mockResolvedValue({ data: { user: { email: null } }, error: null })
    await expect(redeemHandler(post({ ticket: await live() }))).rejects.toMatchObject({ statusCode: 422 })
    expect(generateLink).not.toHaveBeenCalled()
  })
})
