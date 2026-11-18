// @vitest-environment node
//
// server/utils/livekit.ts — the join tokens room live sessions connect with, and closing a
// LiveKit room. What must hold:
//   * a viewer's token can subscribe but never publish; the host's can publish;
//   * nothing rides LiveKit's data channel, and nobody can rewrite their own metadata;
//   * the token is a real HS256 JWT signed with the API secret, issued by the API key,
//     for the user, expiring when asked;
//   * one LiveKit room per SESSION (an old token can't join the next session);
//   * DeleteRoom goes to the project's HTTP origin with an admin token, and never throws.

import { describe, expect, it, vi } from 'vitest'
import { jwtVerify } from 'jose'

const env = vi.hoisted(() => ({ values: {} as Record<string, string | undefined> }))
vi.mock('~~/server/utils/runtimeEnv', () => ({
  readEventEnv: vi.fn((_e: unknown, name: string) => env.values[name])
}))

const {
  removeLiveKitParticipant,
  deleteLiveKitRoom,
  liveKitClaims,
  liveKitConfig,
  liveKitHttpOrigin,
  liveKitRoomName,
  liveKitToken
} = await import('~~/server/utils/livekit')

const CFG = { url: 'wss://nexow.livekit.cloud', apiKey: 'APIkey123', apiSecret: 'a-secret-that-is-long-enough-for-hs256-0123456789' }

describe('liveKitClaims', () => {
  it('lets a viewer subscribe and never publish', () => {
    const claims = liveKitClaims({ identity: 'u1', room: 'r', canPublish: false, ttlSeconds: 60 }) as { video: Record<string, unknown> }
    expect(claims.video).toMatchObject({ room: 'r', roomJoin: true, canSubscribe: true, canPublish: false })
  })

  it('lets the host publish', () => {
    const claims = liveKitClaims({ identity: 'u1', room: 'r', canPublish: true, ttlSeconds: 60 }) as { video: Record<string, unknown> }
    expect(claims.video.canPublish).toBe(true)
  })

  it('hides a viewer from the other participants when asked, never by default', () => {
    const hidden = liveKitClaims({ identity: 'u1', room: 'r', canPublish: false, hidden: true, ttlSeconds: 60 }) as { video: Record<string, unknown> }
    expect(hidden.video.hidden).toBe(true)
    const host = liveKitClaims({ identity: 'u1', room: 'r', canPublish: true, ttlSeconds: 60 }) as { video: Record<string, unknown> }
    expect(host.video).not.toHaveProperty('hidden')
  })

  it('limits what a co-host may publish', () => {
    const claims = liveKitClaims({ identity: 'u1', room: 'r', canPublish: true, canPublishSources: ['camera', 'microphone'], ttlSeconds: 60 }) as { video: Record<string, unknown> }
    expect(claims.video.canPublishSources).toEqual(['camera', 'microphone'])
    const viewer = liveKitClaims({ identity: 'u1', room: 'r', canPublish: false, canPublishSources: ['camera'], ttlSeconds: 60 }) as { video: Record<string, unknown> }
    expect(viewer.video).not.toHaveProperty('canPublishSources')
  })

  it('keeps the data channel and self-metadata closed for everyone', () => {
    for (const canPublish of [true, false]) {
      const claims = liveKitClaims({ identity: 'u1', room: 'r', canPublish, ttlSeconds: 60 }) as { video: Record<string, unknown> }
      expect(claims.video.canPublishData).toBe(false)
      expect(claims.video.canUpdateOwnMetadata).toBe(false)
      expect(claims.video).not.toHaveProperty('roomAdmin')
    }
  })
})

describe('liveKitToken', () => {
  it('is an HS256 JWT signed with the secret, issued by the key, for the user', async () => {
    const token = await liveKitToken({ identity: 'user-1', room: 'nexow-room-a-b', canPublish: false, ttlSeconds: 120 }, CFG)
    const { payload, protectedHeader } = await jwtVerify(token, new TextEncoder().encode(CFG.apiSecret), { issuer: CFG.apiKey })
    expect(protectedHeader.alg).toBe('HS256')
    expect(payload.sub).toBe('user-1')
    expect((payload.video as Record<string, unknown>).room).toBe('nexow-room-a-b')
    const now = Math.floor(Date.now() / 1000)
    expect(payload.exp! - now).toBeGreaterThan(100)
    expect(payload.exp! - now).toBeLessThanOrEqual(120)
  })

  it('does not verify under another secret', async () => {
    const token = await liveKitToken({ identity: 'user-1', room: 'r', canPublish: true, ttlSeconds: 60 }, CFG)
    await expect(jwtVerify(token, new TextEncoder().encode('another-secret-another-secret-another'))).rejects.toThrow()
  })
})

describe('naming and config', () => {
  it('names one LiveKit room per session', () => {
    expect(liveKitRoomName('room-1', 'sess-1')).toBe('nexow-room-room-1-sess-1')
    expect(liveKitRoomName('room-1', 'sess-2')).not.toBe(liveKitRoomName('room-1', 'sess-1'))
  })

  it('turns the websocket URL into the HTTP origin', () => {
    expect(liveKitHttpOrigin('wss://x.livekit.cloud/')).toBe('https://x.livekit.cloud')
    expect(liveKitHttpOrigin('ws://localhost:7880')).toBe('http://localhost:7880')
  })

  it('is off until the URL, key and secret are all set', () => {
    env.values = { NUXT_PUBLIC_LIVEKIT_URL: CFG.url, NUXT_LIVEKIT_API_KEY: CFG.apiKey }
    expect(liveKitConfig({} as never)).toBeNull()
    env.values.NUXT_LIVEKIT_API_SECRET = CFG.apiSecret
    expect(liveKitConfig({} as never)).toEqual(CFG)
    env.values.NUXT_PUBLIC_LIVEKIT_URL = 'javascript:alert(1)'
    expect(liveKitConfig({} as never)).toBeNull()
  })
})

describe('deleteLiveKitRoom', () => {
  it('posts DeleteRoom to the project with an admin token', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    expect(await deleteLiveKitRoom('nexow-room-a-b', CFG, fetchImpl as unknown as typeof fetch)).toBe(true)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://nexow.livekit.cloud/twirp/livekit.RoomService/DeleteRoom')
    expect(JSON.parse(String(init.body))).toEqual({ room: 'nexow-room-a-b' })
    const auth = new Headers(init.headers).get('authorization')!.replace('Bearer ', '')
    const { payload } = await jwtVerify(auth, new TextEncoder().encode(CFG.apiSecret))
    expect((payload.video as Record<string, unknown>).roomCreate).toBe(true)
  })

  it('never throws (the room closes itself once empty anyway)', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('offline') })
    expect(await deleteLiveKitRoom('r', CFG, fetchImpl as unknown as typeof fetch)).toBe(false)
  })
})

describe('removeLiveKitParticipant', () => {
  it('posts RemoveParticipant with a room-admin token for that room', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    expect(await removeLiveKitParticipant('nexow-room-a-b', 'u9', CFG, fetchImpl as unknown as typeof fetch)).toBe(true)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://nexow.livekit.cloud/twirp/livekit.RoomService/RemoveParticipant')
    expect(JSON.parse(String(init.body))).toEqual({ room: 'nexow-room-a-b', identity: 'u9' })
    const auth = new Headers(init.headers).get('authorization')!.replace('Bearer ', '')
    const { payload } = await jwtVerify(auth, new TextEncoder().encode(CFG.apiSecret))
    expect(payload.video).toEqual({ roomAdmin: true, room: 'nexow-room-a-b' })
  })
})

describe('call rooms', () => {
  it('names one room per call and can dispatch an agent through the token', async () => {
    const { liveKitCallName } = await import('~~/server/utils/livekit')
    expect(liveKitCallName('abc')).toBe('nexow-call-abc')
    const claims = liveKitClaims({ identity: 'u1', room: 'r', canPublish: true, canPublishData: true, dispatchAgent: { name: 'kwami', metadata: '{}' }, ttlSeconds: 60 }) as any
    expect(claims.video.canPublishData).toBe(true)
    expect(claims.roomConfig).toEqual({ agents: [{ agentName: 'kwami', metadata: '{}' }] })
    // The default is unchanged: no data channel, no dispatch.
    const plain = liveKitClaims({ identity: 'u1', room: 'r', canPublish: false, ttlSeconds: 60 }) as any
    expect(plain.video.canPublishData).toBe(false)
    expect(plain.roomConfig).toBeUndefined()
  })
})
