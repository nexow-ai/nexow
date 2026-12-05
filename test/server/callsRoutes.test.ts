// @vitest-environment node
//
// /api/calls/* — DM calls. What must hold:
//   * 503 while LiveKit isn't configured, 401 signed out;
//   * the DATABASE decides who may call and join: routes call RPCs as the user and only map
//     error tokens (cannot_call → 403, call_ended → 409, …);
//   * only a JOINED participant of an OPEN call gets a token, for THIS call's LiveKit room,
//     publishing allowed and the data channel on;
//   * Kwami: the first invite dispatches the named agent, a later change goes over the
//     data channel; the RPC runs first so an unauthorized caller dispatches nothing;
//   * ending a call closes the LiveKit room.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { decodeJwt } from 'jose'

const CALL = '33333333-3333-4333-8333-333333333333'
const PEER = '44444444-4444-4444-8444-444444444444'

const authState = vi.hoisted(() => ({ userId: 'u1' as string | null }))
const rpc = vi.hoisted(() => vi.fn())
vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({
  requestUserId: vi.fn(async () => authState.userId),
  requestClient: vi.fn(async () => ({ rpc }))
}))

const ring = vi.hoisted(() => vi.fn())
vi.mock('~~/server/utils/callPush', () => ({ ringCalleesByPush: ring }))

const env = vi.hoisted(() => ({ on: true }))
vi.mock('~~/server/utils/runtimeEnv', () => ({
  readEventEnv: vi.fn((_e: unknown, name: string) => {
    if (!env.on) return undefined
    return ({
      NUXT_PUBLIC_LIVEKIT_URL: 'wss://nexow.livekit.cloud',
      NUXT_LIVEKIT_API_KEY: 'APIkey',
      NUXT_LIVEKIT_API_SECRET: 'secret-secret-secret-secret-secret-secret'
    } as Record<string, string>)[name]
  })
}))

const body = vi.hoisted(() => ({ raw: '' as string }))
vi.mock('h3', async (orig) => ({
  ...(await orig<typeof import('h3')>()),
  readRawBody: vi.fn(async () => body.raw)
}))

type Handler = (event: unknown) => Promise<any>
const routes = {} as Record<'start' | 'token' | 'kwami' | 'end' | 'answer', Handler>
beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  routes.start = (await import(`~~/server/api/calls/${'start'}.post.ts`)).default as unknown as Handler
  for (const name of ['token', 'kwami', 'end', 'answer'] as const) {
    routes[name] = (await import(`~~/server/api/calls/[id]/${name}.post.ts`)).default as unknown as Handler
  }
})

const event = (id = CALL) => ({ context: { params: { id } }, path: `/api/calls/${id}`, method: 'POST', headers: new Headers(), node: { req: { headers: {} }, res: {} } })

async function caught(run: () => Promise<unknown>): Promise<any> {
  try {
    await run()
  } catch (err) {
    return err
  }
  throw new Error('expected the route to reject')
}

const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))

beforeEach(() => {
  authState.userId = 'u1'
  env.on = true
  body.raw = ''
  rpc.mockReset()
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

const row = (over: Record<string, unknown> = {}) => ({ id: CALL, kind: 'dm', media: 'audio', status: 'active', kwami_mode: 'off', my_state: 'joined', ...over })

describe('start', () => {
  it('503 unconfigured, 401 signed out, 400 without exactly one target', async () => {
    env.on = false
    expect((await caught(() => routes.start(event()))).statusCode).toBe(503)
    env.on = true
    authState.userId = null
    expect((await caught(() => routes.start(event()))).statusCode).toBe(401)
    authState.userId = 'u1'
    body.raw = JSON.stringify({ peerId: PEER, groupId: CALL })
    expect((await caught(() => routes.start(event()))).statusMessage).toBe('invalid_target')
  })

  it('calls start_call as the user and maps cannot_call to 403', async () => {
    body.raw = JSON.stringify({ peerId: PEER, media: 'video' })
    rpc.mockResolvedValueOnce({ data: { id: CALL, status: 'ringing' }, error: null })
    expect(await routes.start(event())).toEqual({ id: CALL, status: 'ringing' })
    expect(rpc).toHaveBeenCalledWith('start_call', { p_peer: PEER, p_group: null, p_media: 'video' })
    expect(ring).toHaveBeenCalledWith(expect.anything(), { id: CALL, status: 'ringing' }, 'u1')
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'cannot_call' } })
    expect((await caught(() => routes.start(event()))).statusCode).toBe(403)
  })
})

describe('token', () => {
  it('mints a publishing, data-enabled token for this call\'s room', async () => {
    rpc.mockResolvedValueOnce({ data: [row()], error: null })
    const out = await routes.token(event())
    const claims = decodeJwt(out.token) as any
    expect(claims.sub).toBe('u1')
    expect(claims.video).toMatchObject({ room: `nexow-call-${CALL}`, canPublish: true, canPublishData: true })
    expect(out.url).toBe('wss://nexow.livekit.cloud')
  })

  it('refuses someone not joined, and an ended call', async () => {
    rpc.mockResolvedValueOnce({ data: [row({ my_state: 'invited' })], error: null })
    expect((await caught(() => routes.token(event()))).statusMessage).toBe('not_participant')
    rpc.mockResolvedValueOnce({ data: [row({ status: 'ended' })], error: null })
    expect((await caught(() => routes.token(event()))).statusMessage).toBe('call_ended')
    rpc.mockResolvedValueOnce({ data: [], error: null })
    expect((await caught(() => routes.token(event()))).statusCode).toBe(404)
  })
})

describe('kwami', () => {
  it('dispatches the agent on the first invite, with the inviter in its metadata', async () => {
    body.raw = JSON.stringify({ mode: 'notes' })
    rpc.mockResolvedValueOnce({ data: [row()], error: null }).mockResolvedValueOnce({ data: { id: CALL, mode: 'notes' }, error: null })
    await routes.kwami(event())
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }]
    expect(url).toContain('AgentDispatchService/CreateDispatch')
    expect(JSON.parse(init.body)).toMatchObject({ room: `nexow-call-${CALL}`, agent_name: 'nexow-kwami-call' })
    expect(JSON.parse(JSON.parse(init.body).metadata)).toEqual({ callId: CALL, mode: 'notes', invokerId: 'u1', locale: 'en' })
  })

  it('hands the inviter\'s language to the agent so it can greet in it (and falls back to English)', async () => {
    body.raw = JSON.stringify({ mode: 'talk', locale: 'es-MX' })
    rpc.mockResolvedValueOnce({ data: [row()], error: null }).mockResolvedValueOnce({ data: {}, error: null })
    await routes.kwami(event())
    let init = (fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1]
    expect(JSON.parse(JSON.parse(init.body).metadata).locale).toBe('es')

    fetchMock.mockClear()
    body.raw = JSON.stringify({ mode: 'talk', locale: '../../etc' })
    rpc.mockResolvedValueOnce({ data: [row()], error: null }).mockResolvedValueOnce({ data: {}, error: null })
    await routes.kwami(event())
    init = (fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1]
    expect(JSON.parse(JSON.parse(init.body).metadata).locale).toBe('en')
  })

  it('uses the data channel for a mode change and dispatches nothing when refused', async () => {
    body.raw = JSON.stringify({ mode: 'talk' })
    rpc.mockResolvedValueOnce({ data: [row({ kwami_mode: 'notes' })], error: null }).mockResolvedValueOnce({ data: {}, error: null })
    await routes.kwami(event())
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toContain('RoomService/SendData')

    fetchMock.mockClear()
    rpc.mockResolvedValueOnce({ data: [row()], error: null }).mockResolvedValueOnce({ data: null, error: { message: 'not_participant' } })
    expect((await caught(() => routes.kwami(event()))).statusCode).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()

    body.raw = JSON.stringify({ mode: 'bogus' })
    expect((await caught(() => routes.kwami(event()))).statusMessage).toBe('invalid_mode')
  })
})

describe('end', () => {
  it('closes the LiveKit room when the call really ended', async () => {
    rpc.mockResolvedValueOnce({ data: true, error: null })
    expect(await routes.end(event())).toEqual({ ok: true })
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toContain('RoomService/DeleteRoom')
    fetchMock.mockClear()
    rpc.mockResolvedValueOnce({ data: false, error: null })
    expect(await routes.end(event())).toEqual({ ok: false })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('404 for a malformed id', async () => {
    expect((await caught(() => routes.end(event('nope')))).statusCode).toBe(404)
  })
})
