// @vitest-environment node
//
// /api/calls/agent/* — the routes Kwami's agent process calls. What must hold:
//   * a shared secret or nothing: 503 when unset, 401 when wrong;
//   * a call nobody invited Kwami to (kwami_mode off), or one that ended, takes no transcript,
//     no billing and no orders;
//   * transcript speakers must be people on the call (or Kwami); strangers are dropped;
//   * an ORDER runs as the speaker — and only a JOINED participant can give one;
//   * billing is idempotent per {call, minute}, charged to whoever invited Kwami, and tells the
//     agent to stop when the credits run out.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler } from 'h3'

const CALL = '33333333-3333-4333-8333-333333333333'
const A = '44444444-4444-4444-8444-444444444444'
const B = '55555555-5555-4555-8555-555555555555'
const SECRET = 'agent-secret-agent-secret-0123456789'

const env = vi.hoisted(() => ({ secret: undefined as string | undefined }))
vi.mock('~~/server/utils/runtimeEnv', () => ({ readEventEnv: vi.fn((_e: unknown, n: string) => (n === 'NUXT_KWAMI_AGENT_SECRET' ? env.secret : undefined)) }))

const body = vi.hoisted(() => ({ raw: '' }))
const headers = vi.hoisted(() => ({ secret: '' as string }))
vi.mock('h3', async (orig) => ({
  ...(await orig<typeof import('h3')>()),
  readRawBody: vi.fn(async () => body.raw),
  getHeader: vi.fn((_e: unknown, name: string) => (name === 'x-nexow-agent-secret' ? headers.secret : undefined)),
  getQuery: vi.fn(() => ({ callId: CALL }))
}))

const db = vi.hoisted(() => ({
  call: null as Record<string, unknown> | null,
  people: [] as { user_id: string, state: string }[],
  inserted: [] as unknown[]
}))
vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      const chain = () => q
      Object.assign(q, {
        select: chain, eq: chain, in: chain, order: chain, limit: chain,
        maybeSingle: async () => {
          if (table === 'calls') return { data: db.call, error: null }
          if (table === 'call_participants') return { data: db.people[0] ?? null, error: null }
          if (table === 'profiles') return { data: { storage_mode: 'cloud' }, error: null }
          return { data: null, error: null }
        },
        insert: async (rows: unknown) => { db.inserted.push(rows); return { error: null } },
        then: (res: (v: unknown) => unknown) => res({ data: table === 'call_participants' ? db.people : [], error: null })
      })
      return q
    }
  })
}))

const charge = vi.hoisted(() => vi.fn())
vi.mock('~~/server/utils/billing/credits', () => ({ chargeFlatCredits: charge }))
const runner = vi.hoisted(() => ({ create: vi.fn(), exec: vi.fn() }))
vi.mock('~~/server/utils/copilotRunner', () => ({ createCopilotRun: runner.create, executeCopilotRun: runner.exec }))

type Handler = (event: unknown) => Promise<any>
const routes = {} as Record<'transcript' | 'billing' | 'order', Handler>
beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  for (const name of ['transcript', 'billing', 'order'] as const) {
    routes[name] = (await import(`~~/server/api/calls/agent/${name}.post.ts`)).default as unknown as Handler
  }
})

const ev = () => ({ context: {}, path: '/api/calls/agent', method: 'POST', headers: new Headers(), node: { req: { headers: {} }, res: {} } })
async function caught(run: () => Promise<unknown>): Promise<any> {
  try { await run() } catch (e) { return e }
  throw new Error('expected rejection')
}

beforeEach(() => {
  env.secret = SECRET
  headers.secret = SECRET
  body.raw = ''
  db.call = { id: CALL, kind: 'dm', kwami_mode: 'talk', kwami_invited_by: A, ended_at: null }
  db.people = [{ user_id: A, state: 'joined' }, { user_id: B, state: 'joined' }]
  db.inserted = []
  charge.mockReset()
  runner.create.mockReset()
  runner.exec.mockReset()
})

describe('auth', () => {
  it('503 without a configured secret, 401 with a wrong one', async () => {
    env.secret = undefined
    expect((await caught(() => routes.transcript(ev()))).statusCode).toBe(503)
    env.secret = SECRET
    headers.secret = 'nope'
    expect((await caught(() => routes.transcript(ev()))).statusCode).toBe(401)
  })
})

describe('call gate', () => {
  it('refuses a call Kwami was not invited to, and an ended one', async () => {
    body.raw = JSON.stringify({ callId: CALL, segments: [{ speakerId: A, text: 'hi' }] })
    db.call = { ...db.call, kwami_mode: 'off' }
    expect((await caught(() => routes.transcript(ev()))).statusMessage).toBe('kwami_not_invited')
    db.call = { ...db.call, kwami_mode: 'notes', ended_at: '2026-11-16T00:00:00Z' }
    expect((await caught(() => routes.transcript(ev()))).statusMessage).toBe('call_ended')
  })
})

describe('transcript', () => {
  it('keeps people on the call and Kwami, drops strangers and empty text', async () => {
    body.raw = JSON.stringify({ callId: CALL, segments: [
      { speakerId: A, text: ' hello ', tOffsetMs: 10 },
      { speakerId: '99999999-9999-4999-8999-999999999999', text: 'intruder' },
      { isKwami: true, text: 'noted' },
      { speakerId: B, text: '   ' }
    ] })
    expect(await routes.transcript(ev())).toEqual({ stored: 2 })
    const rows = db.inserted[0] as { speaker_id: string | null, is_kwami: boolean, text: string }[]
    expect(rows.map((r) => [r.speaker_id, r.is_kwami, r.text])).toEqual([[A, false, 'hello'], [null, true, 'noted']])
  })
})

describe('billing', () => {
  it('charges the inviter once per call-minute, and says stop when credits run out', async () => {
    body.raw = JSON.stringify({ callId: CALL, minute: 3 })
    charge.mockResolvedValueOnce({ insufficient: false })
    expect(await routes.billing(ev())).toEqual({ stop: false })
    expect(charge).toHaveBeenCalledWith(expect.anything(), A, expect.objectContaining({ idempotencyKey: `kwami-call:${CALL}:3`, label: 'voice:bot' }))
    charge.mockResolvedValueOnce({ insufficient: true })
    expect(await routes.billing(ev())).toMatchObject({ stop: true, reason: 'insufficient_credits' })
    body.raw = JSON.stringify({ callId: CALL, minute: -1 })
    expect((await caught(() => routes.billing(ev()))).statusCode).toBe(400)
  })
})

describe('order', () => {
  it('runs the Copilot turn AS the speaker and returns the reply text', async () => {
    body.raw = JSON.stringify({ callId: CALL, speakerId: B, text: 'kwami add a task' })
    runner.create.mockResolvedValueOnce({ id: 'run1', status: 'running' })
    runner.exec.mockImplementationOnce(async (_db: unknown, _run: unknown, opts: { attached: (f: unknown) => void }) => {
      opts.attached({ type: 'event', ev: { kind: 'text-delta', blockKey: 'b', delta: 'Done' } })
      opts.attached({ type: 'event', ev: { kind: 'text-delta', blockKey: 'b', delta: '.' } })
      return { status: 'done' }
    })
    expect(await routes.order(ev())).toEqual({ reply: 'Done.', status: 'done' })
    const input = runner.create.mock.calls[0]![1] as { userId: string, conversationId: string, payload: { scope: { trading: boolean }, spoken: unknown } }
    expect(input.userId).toBe(B)
    expect(input.conversationId).toBe(`kwami-call-${CALL}-${B}`)
    expect(input.payload.scope.trading).toBe(false)
    expect(input.payload.spoken).toEqual({ persona: 'Nexow' })
  })

  it('refuses an order from someone who is not joined', async () => {
    body.raw = JSON.stringify({ callId: CALL, speakerId: B, text: 'kwami do it' })
    db.people = [{ user_id: B, state: 'left' }]
    expect((await caught(() => routes.order(ev()))).statusMessage).toBe('not_participant')
    expect(runner.create).not.toHaveBeenCalled()
  })
})
