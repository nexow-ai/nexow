// @vitest-environment node
//
// /api/copilot/voice/{session,tick,speak} — Kwami's Realtime voice on the platform key,
// and the ElevenLabs mouth.
// What must hold:
//   * 401 before anything else; 503 on a server without an OpenAI key; 400 on a bad body;
//   * the minted session can NEVER answer by itself (create_response false) and the
//     platform key never reaches the client — only the short-lived secret does;
//   * the first minutes are charged at mint, idempotently per session; an account that
//     can't pay gets a 402 and NO secret;
//   * an upstream failure costs nothing;
//   * ticks charge one minute each, idempotently per (session, minute);
//   * speak charges per character BEFORE ElevenLabs is called, once per (session, chunk),
//     falls back to Rachel when the plan refuses a voice, and refunds an upstream failure.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler, setResponseHeader } from 'h3'
import { creditsForElevenChars, creditsForVoiceMinutes, VOICE_PREPAID_MINUTES } from '~/codegen/credits'

const authState = vi.hoisted(() => ({ userId: 'u1' as string | null }))
vi.mock('~~/server/utils/requestUser', () => ({
  requestUserId: vi.fn(async () => authState.userId),
  requestClient: vi.fn(async () => ({}))
}))

const envState = vi.hoisted(() => ({ key: 'sk-platform' as string | undefined, eleven: 'xi-platform' as string | undefined }))
vi.mock('~~/server/utils/runtimeEnv', () => ({
  readEventEnv: vi.fn((_e: unknown, name: string) => (name === 'NUXT_OPENAI_API_KEY' ? envState.key : name === 'NUXT_ELEVENLABS_API_KEY' ? envState.eleven : undefined))
}))

vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: vi.fn(() => ({})) }))

const charges = vi.hoisted(() => ({
  calls: [] as { userId: string, input: Record<string, unknown> }[],
  refunds: [] as { userId: string, input: Record<string, unknown> }[],
  insufficient: false
}))
vi.mock('~~/server/utils/billing/credits', () => ({
  chargeFlatCredits: vi.fn(async (_db: unknown, userId: string, input: Record<string, unknown>) => {
    charges.calls.push({ userId, input })
    return { charged: charges.insufficient ? 0 : input.credits, granted: 0, insufficient: charges.insufficient }
  }),
  refundFlatCredits: vi.fn(async (_db: unknown, userId: string, input: Record<string, unknown>) => {
    charges.refunds.push({ userId, input })
  })
}))

const h3State = vi.hoisted(() => ({ body: undefined as unknown }))
beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.setResponseHeader = setResponseHeader
  g.readBody = vi.fn(async () => h3State.body)
})

type Handler = (event: unknown) => Promise<any>
let session: Handler
let tick: Handler
let speak: Handler
beforeAll(async () => {
  speak = (await import('~~/server/api/copilot/voice/speak.post')).default as unknown as Handler
  session = (await import('~~/server/api/copilot/voice/session.post')).default as unknown as Handler
  tick = (await import('~~/server/api/copilot/voice/tick.post')).default as unknown as Handler
})

function event() {
  const resHeaders: Record<string, string> = {}
  return {
    path: '/api/copilot/voice/session',
    method: 'POST',
    context: {},
    headers: new Headers(),
    node: { req: { headers: {} }, res: { setHeader: (k: string, v: string) => { resHeaders[k] = v }, getHeader: (k: string) => resHeaders[k] } },
    resHeaders
  }
}

async function caught(run: () => Promise<unknown>): Promise<any> {
  try {
    await run()
  } catch (err) {
    return err
  }
  throw new Error('expected the route to reject')
}

const fetchMock = vi.fn()
const GOOD = { sessionId: 'sess_abc123', voice: 'cedar', speed: 1, delivery: 'Calm.', language: 'en', mode: 'handsFree' }

beforeEach(() => {
  authState.userId = 'u1'
  envState.key = 'sk-platform'
  envState.eleven = 'xi-platform'
  charges.calls = []
  charges.refunds = []
  charges.insufficient = false
  h3State.body = { ...GOOD }
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ value: 'ek_short', expires_at: 123 }), { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})

describe('POST /api/copilot/voice/session', () => {
  it('is 401 for a signed-out caller, before touching anything', async () => {
    authState.userId = null
    expect((await caught(() => session(event()))).statusCode).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(charges.calls).toEqual([])
  })

  it('is 503 without a server OpenAI key', async () => {
    envState.key = undefined
    const prev = { a: process.env.OPENAI_API_KEY, b: process.env.NUXT_OPENAI_API_KEY }
    delete process.env.OPENAI_API_KEY
    delete process.env.NUXT_OPENAI_API_KEY
    try {
      expect((await caught(() => session(event()))).statusCode).toBe(503)
    } finally {
      if (prev.a !== undefined) process.env.OPENAI_API_KEY = prev.a
      if (prev.b !== undefined) process.env.NUXT_OPENAI_API_KEY = prev.b
    }
  })

  it('is 400 on a voice the catalog does not have', async () => {
    h3State.body = { ...GOOD, voice: 'nova' }
    expect((await caught(() => session(event()))).statusCode).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('mints a listening-only session and returns only the short-lived secret', async () => {
    const out = await session(event())
    expect(out).toMatchObject({ value: 'ek_short', sessionId: 'sess_abc123', prepaidMinutes: VOICE_PREPAID_MINUTES })
    expect(JSON.stringify(out)).not.toContain('sk-platform')

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://api.openai.com/v1/realtime/client_secrets')
    expect(init.headers.Authorization).toBe('Bearer sk-platform')
    expect(init.headers['OpenAI-Safety-Identifier']).toMatch(/^[0-9a-f]{64}$/)
    const body = JSON.parse(init.body)
    expect(body.expires_after).toEqual({ anchor: 'created_at', seconds: 60 })
    expect(body.session.audio.input.turn_detection).toMatchObject({ create_response: false, interrupt_response: false })
    expect(body.session.audio.output.voice).toBe('cedar')
  })

  it('charges the prepaid minutes once per session id', async () => {
    await session(event())
    expect(charges.calls).toHaveLength(1)
    expect(charges.calls[0]).toMatchObject({
      userId: 'u1',
      input: { kind: 'copilot', label: 'voice:session', credits: creditsForVoiceMinutes(VOICE_PREPAID_MINUTES), idempotencyKey: 'kwami-voice:u1:sess_abc123:0' }
    })
  })

  it('withholds the secret when the account cannot pay', async () => {
    charges.insufficient = true
    const err = await caught(() => session(event()))
    expect(err.statusCode).toBe(402)
    expect(JSON.stringify(err)).not.toContain('ek_short')
  })

  it('costs nothing when OpenAI refuses', async () => {
    fetchMock.mockResolvedValue(new Response('nope', { status: 500 }))
    expect((await caught(() => session(event()))).statusCode).toBe(502)
    expect(charges.calls).toEqual([])
  })
})

describe('POST /api/copilot/voice/tick', () => {
  it('charges one minute, keyed by session and minute', async () => {
    h3State.body = { sessionId: 'sess_abc123', minute: VOICE_PREPAID_MINUTES + 1 }
    expect(await tick(event())).toMatchObject({ ok: true, minute: VOICE_PREPAID_MINUTES + 1 })
    expect(charges.calls[0]!.input).toMatchObject({ credits: creditsForVoiceMinutes(1), idempotencyKey: `kwami-voice:u1:sess_abc123:${VOICE_PREPAID_MINUTES + 1}` })
  })

  it('refuses a prepaid minute and tells an empty account to hang up', async () => {
    h3State.body = { sessionId: 'sess_abc123', minute: 1 }
    expect((await caught(() => tick(event()))).statusCode).toBe(400)
    h3State.body = { sessionId: 'sess_abc123', minute: VOICE_PREPAID_MINUTES + 1 }
    charges.insufficient = true
    expect((await caught(() => tick(event()))).statusCode).toBe(402)
  })

  it('is 401 signed out', async () => {
    authState.userId = null
    expect((await caught(() => tick(event()))).statusCode).toBe(401)
  })
})

describe('POST /api/copilot/voice/speak', () => {
  const ALEX = '7ilYbYb99yBZGMUUKSaf'
  const RACHEL = '21m00Tcm4TlvDq8ikWAM'
  const CHUNK = { sessionId: 'sess_abc123', chunkId: 'k3', voice: ALEX, text: '  Hola,   ¿qué tal?  ', language: 'es' }
  const mp3 = (status = 200) => new Response(status === 200 ? new Uint8Array([0xff, 0xfb]) : 'refused', { status })

  beforeEach(() => {
    h3State.body = { ...CHUNK }
    fetchMock.mockResolvedValue(mp3())
  })

  it('is 401 signed out and 503 without a server ElevenLabs key, before any charge', async () => {
    authState.userId = null
    expect((await caught(() => speak(event()))).statusCode).toBe(401)
    authState.userId = 'u1'
    envState.eleven = undefined
    const prev = process.env.NUXT_ELEVENLABS_API_KEY
    delete process.env.NUXT_ELEVENLABS_API_KEY
    try {
      expect((await caught(() => speak(event()))).statusCode).toBe(503)
    } finally {
      if (prev !== undefined) process.env.NUXT_ELEVENLABS_API_KEY = prev
    }
    expect(charges.calls).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('is 400 on an OpenAI voice, an unknown voice or no text', async () => {
    for (const bad of [{ voice: 'cedar' }, { voice: 'nope' }, { text: '   ' }, { chunkId: 'a b' }]) {
      h3State.body = { ...CHUNK, ...bad }
      expect((await caught(() => speak(event()))).statusCode).toBe(400)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('charges per character once per chunk, then streams ElevenLabs back with the server key', async () => {
    const out = await speak(event())
    expect(out).toBeInstanceOf(ReadableStream)
    const text = 'Hola, ¿qué tal?'
    expect(charges.calls).toHaveLength(1)
    expect(charges.calls[0]!.input).toMatchObject({ label: 'voice:speak', credits: creditsForElevenChars(text.length), idempotencyKey: 'kwami-eleven:u1:sess_abc123:k3' })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`https://api.elevenlabs.io/v1/text-to-speech/${ALEX}/stream?output_format=mp3_44100_64`)
    expect(init.headers['xi-api-key']).toBe('xi-platform')
    expect(JSON.parse(init.body)).toEqual({ text, model_id: 'eleven_v4_turbo', language_code: 'es' })
  })

  it('never calls ElevenLabs for an account that cannot pay', async () => {
    charges.insufficient = true
    expect((await caught(() => speak(event()))).statusCode).toBe(402)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads with Rachel when the plan refuses a Voice Library voice', async () => {
    fetchMock.mockResolvedValueOnce(mp3(402)).mockResolvedValueOnce(mp3())
    await speak(event())
    expect(fetchMock.mock.calls[1]![0]).toContain(`/text-to-speech/${RACHEL}/`)
    expect(charges.refunds).toEqual([])
  })

  it('refunds the chunk when ElevenLabs fails', async () => {
    fetchMock.mockResolvedValue(mp3(500))
    expect((await caught(() => speak(event()))).statusCode).toBe(502)
    expect(charges.refunds).toHaveLength(1)
    expect(charges.refunds[0]!.input).toMatchObject({ credits: charges.calls[0]!.input.credits, idempotencyKey: 'kwami-eleven:u1:sess_abc123:k3:refund' })
  })
})
