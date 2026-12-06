// @vitest-environment node
//
// /api/rooms/:id/live/{start,token,heartbeat,end} — room live sessions. What must hold:
//   * 503 while LiveKit isn't configured (a deploy can ship before its env), 401 signed out;
//   * the DATABASE decides who may go live and who may watch: the routes call the RPCs as
//     the user and only map their error tokens (not_owner → 403, main_room → 409, …);
//   * the host gets a publishing token, a viewer a subscribe-only one, for THIS session's
//     LiveKit room; a room that isn't live answers 409 and no token;
//   * end closes the LiveKit room (everyone drops) — but not when it only attaches the
//     recording, which arrives after the stream is already over.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { decodeJwt } from 'jose'

const ROOM = '11111111-1111-4111-8111-111111111111'
const SESSION = '22222222-2222-4222-8222-222222222222'

const authState = vi.hoisted(() => ({ userId: 'u1' as string | null }))
const rpc = vi.hoisted(() => vi.fn())
vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({
  requestUserId: vi.fn(async () => authState.userId),
  requestClient: vi.fn(async () => ({ rpc }))
}))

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
const routes = {} as Record<'start' | 'token' | 'heartbeat' | 'end' | 'stage', Handler>
beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  for (const name of ['start', 'token', 'heartbeat', 'end', 'stage'] as const) {
    routes[name] = (await import(`~~/server/api/rooms/[id]/live/${name}.post.ts`)).default as unknown as Handler
  }
})

function event(roomId = ROOM) {
  return { context: { params: { id: roomId } }, path: `/api/rooms/${roomId}/live`, method: 'POST', headers: new Headers(), node: { req: { headers: {} }, res: {} } }
}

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

describe('POST start', () => {
  it('is 503 until LiveKit is configured, before touching the database', async () => {
    env.on = false
    body.raw = JSON.stringify({ sources: { camera: true } })
    const err = await caught(() => routes.start(event()))
    expect(err.statusCode).toBe(503)
    expect(err.statusMessage).toBe('live_unavailable')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('is 401 signed out', async () => {
    authState.userId = null
    expect((await caught(() => routes.start(event()))).statusCode).toBe(401)
  })

  it('needs the screen or the camera', async () => {
    body.raw = JSON.stringify({ sources: { mic: true } })
    const err = await caught(() => routes.start(event()))
    expect(err.statusCode).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rejects a path that is not a room id', async () => {
    expect((await caught(() => routes.start(event('../../x')))).statusCode).toBe(404)
  })

  it('leaves ownership to the database and maps its answer', async () => {
    body.raw = JSON.stringify({ sources: { camera: true } })
    for (const [token, status] of [['not_owner', 403], ['main_room', 409], ['rate_limited', 429]] as const) {
      rpc.mockResolvedValueOnce({ data: null, error: { message: token } })
      const err = await caught(() => routes.start(event()))
      expect(err.statusCode).toBe(status)
      expect(err.statusMessage).toBe(token)
    }
  })

  it('opens the session as the user and hands back a PUBLISHING token for its LiveKit room', async () => {
    body.raw = JSON.stringify({ sources: { camera: true, screen: true, mic: true, evil: 1 }, record: true })
    rpc.mockResolvedValueOnce({ data: SESSION, error: null })
    const res = await routes.start(event())
    expect(rpc).toHaveBeenCalledWith('start_room_live', {
      p_room_id: ROOM,
      p_sources: { camera: true, screen: true, mic: true },
      p_recording: true
    })
    expect(res.sessionId).toBe(SESSION)
    expect(res.url).toBe('wss://nexow.livekit.cloud')
    const claims = decodeJwt(res.token)
    expect(claims.sub).toBe('u1')
    expect(claims.video).toMatchObject({ room: `nexow-room-${ROOM}-${SESSION}`, canPublish: true })
  })
})

describe('POST token', () => {
  const liveRow = { session_id: SESSION, host_id: 'host', started_at: '2026-11-13T20:00:00Z', sources: { camera: true }, recording: false }

  it('gives a viewer a subscribe-only token', async () => {
    rpc.mockResolvedValueOnce({ data: [liveRow], error: null })
    const res = await routes.token(event())
    expect(rpc).toHaveBeenCalledWith('room_live_status', { p_room_id: ROOM })
    expect(res.role).toBe('viewer')
    expect(decodeJwt(res.token).video).toMatchObject({ room: `nexow-room-${ROOM}-${SESSION}`, canPublish: false, canSubscribe: true, hidden: true })
  })

  it('recognises the host coming back', async () => {
    authState.userId = 'host'
    rpc.mockResolvedValueOnce({ data: [liveRow], error: null })
    const res = await routes.token(event())
    expect(res.role).toBe('host')
    expect((decodeJwt(res.token).video as Record<string, unknown>).canPublish).toBe(true)
    expect(decodeJwt(res.token).video).not.toHaveProperty('hidden')
  })

  it('gives a co-host a visible token that may publish its camera and mic only', async () => {
    rpc.mockResolvedValueOnce({ data: [liveRow], error: null })
    rpc.mockResolvedValueOnce({ data: 'cohost', error: null })
    const res = await routes.token(event())
    expect(rpc).toHaveBeenLastCalledWith('room_live_stage_role', { p_session: SESSION })
    expect(res.role).toBe('cohost')
    const video = decodeJwt(res.token).video as Record<string, unknown>
    expect(video).toMatchObject({ canPublish: true, canPublishSources: ['camera', 'microphone'] })
    expect(video).not.toHaveProperty('hidden')
  })

  it('stays a viewer when the stage can\'t say (0211 not applied)', async () => {
    rpc.mockResolvedValueOnce({ data: [liveRow], error: null })
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })
    const res = await routes.token(event())
    expect(res.role).toBe('viewer')
  })

  it('is 409 and tokenless when the room is not live (or not readable)', async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null })
    const err = await caught(() => routes.token(event()))
    expect(err.statusCode).toBe(409)
    expect(err.statusMessage).toBe('not_live')
  })
})

describe('POST heartbeat', () => {
  it('reports whether the session is still on', async () => {
    body.raw = JSON.stringify({ sessionId: SESSION })
    rpc.mockResolvedValueOnce({ data: true, error: null })
    expect(await routes.heartbeat(event())).toEqual({ live: true })
    rpc.mockResolvedValueOnce({ data: false, error: null })
    expect(await routes.heartbeat(event())).toEqual({ live: false })
    expect(rpc).toHaveBeenCalledWith('heartbeat_room_live', { p_session_id: SESSION })
  })

  it('wants a session id', async () => {
    body.raw = JSON.stringify({ sessionId: 'nope' })
    expect((await caught(() => routes.heartbeat(event()))).statusCode).toBe(400)
  })
})

describe('POST end', () => {
  it('ends the session and closes the LiveKit room', async () => {
    body.raw = JSON.stringify({ sessionId: SESSION, peakViewers: 12.7 })
    rpc.mockResolvedValueOnce({ data: true, error: null })
    expect(await routes.end(event())).toEqual({ ended: true })
    expect(rpc).toHaveBeenCalledWith('end_room_live', { p_session_id: SESSION, p_recording_url: null, p_peak_viewers: 13 })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://nexow.livekit.cloud/twirp/livekit.RoomService/DeleteRoom')
    expect(JSON.parse(String(init.body))).toEqual({ room: `nexow-room-${ROOM}-${SESSION}` })
  })

  it('reads a beacon (a text body) the same way', async () => {
    body.raw = `{"sessionId":"${SESSION}","peakViewers":3}`
    rpc.mockResolvedValueOnce({ data: true, error: null })
    expect(await routes.end(event())).toEqual({ ended: true })
  })

  it('only stamps the recording when one arrives later', async () => {
    const recordingUrl = `https://x.supabase.co/storage/v1/object/public/profile-posts/u1/room-live/${SESSION}.mp4`
    body.raw = JSON.stringify({ sessionId: SESSION, recordingUrl })
    rpc.mockResolvedValueOnce({ data: true, error: null })
    await routes.end(event())
    expect(rpc).toHaveBeenCalledWith('end_room_live', { p_session_id: SESSION, p_recording_url: recordingUrl, p_peak_viewers: null })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('is 403 for anyone but the host, and closes nothing', async () => {
    body.raw = JSON.stringify({ sessionId: SESSION })
    rpc.mockResolvedValueOnce({ data: false, error: null })
    expect((await caught(() => routes.end(event()))).statusCode).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('passes a bad recording URL back as a 400', async () => {
    body.raw = JSON.stringify({ sessionId: SESSION, recordingUrl: 'https://evil.io/x.mp4' })
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'invalid_recording' } })
    expect((await caught(() => routes.end(event()))).statusCode).toBe(400)
  })
})

describe('POST stage', () => {
  it('takes someone off the stage as the host, then drops their publishing connection', async () => {
    const other = '33333333-3333-4333-8333-333333333333'
    body.raw = JSON.stringify({ sessionId: SESSION, profileId: other })
    rpc.mockResolvedValueOnce({ data: 'removed', error: null })
    expect(await routes.stage(event())).toEqual({ state: 'removed' })
    expect(rpc).toHaveBeenCalledWith('remove_from_live_stage', { p_session: SESSION, p_profile: other })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://nexow.livekit.cloud/twirp/livekit.RoomService/RemoveParticipant')
    expect(JSON.parse(String(init.body))).toEqual({ room: `nexow-room-${ROOM}-${SESSION}`, identity: other })
  })

  it('steps the caller down when no one else is named', async () => {
    body.raw = JSON.stringify({ sessionId: SESSION })
    rpc.mockResolvedValueOnce({ data: 'left', error: null })
    await routes.stage(event())
    expect(rpc).toHaveBeenCalledWith('remove_from_live_stage', { p_session: SESSION, p_profile: 'u1' })
  })
})
