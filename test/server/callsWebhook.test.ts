// @vitest-environment node
//
// /api/calls/livekit-webhook — LiveKit's signed event. What must hold: a bad or missing signature
// is 401 and closes nothing; a body that doesn't match the signed hash is 401; only room_finished
// for a call room closes a call; everything else is a quiet 200.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler, getHeader } from 'h3'
import { createHash } from 'node:crypto'
import { SignJWT } from 'jose'

const CALL = '11111111-1111-4111-8111-111111111111'
const SECRET = 'secret-secret-secret-secret-secret-secret'

const rpc = vi.hoisted(() => vi.fn(async () => ({ error: null })))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => ({ rpc }) }))
vi.mock('~~/server/utils/runtimeEnv', () => ({
  readEventEnv: vi.fn((_e: unknown, name: string) => ({
    NUXT_PUBLIC_LIVEKIT_URL: 'wss://nexow.livekit.cloud',
    NUXT_LIVEKIT_API_KEY: 'APIkey',
    NUXT_LIVEKIT_API_SECRET: SECRET
  } as Record<string, string>)[name])
}))

const raw = vi.hoisted(() => ({ body: '', auth: '' }))
vi.mock('h3', async (orig) => ({
  ...(await orig<typeof import('h3')>()),
  readRawBody: vi.fn(async () => raw.body),
  getHeader: vi.fn(() => raw.auth)
}))

let handler: (e: unknown) => Promise<any>
beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readRawBody = (await import('h3')).readRawBody
  g.getHeader = getHeader
  handler = (await import(`~~/server/api/calls/${'livekit-webhook'}.post.ts`)).default as unknown as typeof handler
})

async function sign(body: string, over: { sha?: string, secret?: string } = {}): Promise<string> {
  const sha = over.sha ?? createHash('sha256').update(body).digest('base64')
  return new SignJWT({ sha256: sha }).setProtectedHeader({ alg: 'HS256' }).setIssuer('APIkey').setExpirationTime('5m')
    .sign(new TextEncoder().encode(over.secret ?? SECRET))
}
async function send(body: string, auth?: string): Promise<any> {
  raw.body = body
  raw.auth = auth ?? await sign(body)
  return handler({})
}
async function rejected(run: () => Promise<unknown>): Promise<any> {
  try { await run() } catch (e) { return e }
  throw new Error('expected rejection')
}

beforeEach(() => { rpc.mockClear() })

describe('LiveKit webhook', () => {
  it('closes the call when its room finishes', async () => {
    expect(await send(JSON.stringify({ event: 'room_finished', room: { name: `nexow-call-${CALL}` } }))).toEqual({ ok: true })
    expect(rpc).toHaveBeenCalledWith('webhook_close_call', { p_call: CALL, p_reason: 'room_finished' })
  })

  it('ignores other events and rooms that are not calls', async () => {
    await send(JSON.stringify({ event: 'participant_joined', room: { name: `nexow-call-${CALL}` } }))
    await send(JSON.stringify({ event: 'room_finished', room: { name: 'nexow-room-x-y' } }))
    await send(JSON.stringify({ event: 'room_finished', room: { name: 'nexow-call-not-a-uuid' } }))
    expect(rpc).not.toHaveBeenCalled()
  })

  it('is 401 without a signature, with the wrong secret, or when the body was changed', async () => {
    const body = JSON.stringify({ event: 'room_finished', room: { name: `nexow-call-${CALL}` } })
    expect((await rejected(() => send(body, ''))).statusCode).toBe(401)
    const wrongSecret = await sign(body, { secret: 'another-secret-another-secret-another' })
    const wrongHash = await sign(body, { sha: 'AAAA' })
    expect((await rejected(() => send(body, wrongSecret))).statusCode).toBe(401)
    expect((await rejected(() => send(body, wrongHash))).statusCode).toBe(401)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('still answers 200 when the close fails (LiveKit must not retry forever)', async () => {
    rpc.mockResolvedValueOnce({ error: { message: 'boom' } } as never)
    expect(await send(JSON.stringify({ event: 'room_finished', room: { name: `nexow-call-${CALL}` } }))).toEqual({ ok: true })
  })
})
