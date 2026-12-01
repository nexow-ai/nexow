// @vitest-environment node
//
// The connect-time key check behind the AI tab (server/utils/aiProviderKeys.ts):
// one fixed host per provider id, one free read-only GET, and a rejection that
// reads as "the key is wrong" whichever status the provider chose to say it with.
// Same globalThis-stubbing pattern as the simpleKeyedProxy test.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError } from 'h3'

const fetchMock = vi.fn()

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.createError = createError
})

let checkAiProviderKey: typeof import('~~/server/utils/aiProviderKeys').checkAiProviderKey
let AI_KEY_CHECKS: typeof import('~~/server/utils/aiProviderKeys').AI_KEY_CHECKS

beforeAll(async () => {
  const mod = await import('~~/server/utils/aiProviderKeys')
  checkAiProviderKey = mod.checkAiProviderKey
  AI_KEY_CHECKS = mod.AI_KEY_CHECKS
})

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

function respond(status: number, body: unknown = {}) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))
}

function lastCall(): { url: string; headers: Record<string, string> } {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit]
  return { url, headers: init.headers as Record<string, string> }
}

async function rejection(p: Promise<unknown>): Promise<{ statusCode: number; statusMessage: string }> {
  try {
    await p
  } catch (err) {
    return err as { statusCode: number; statusMessage: string }
  }
  throw new Error('expected the check to reject')
}

describe('checkAiProviderKey', () => {
  it('covers every AI venue that collects a key', () => {
    expect(Object.keys(AI_KEY_CHECKS).sort()).toEqual(
      ['anthropic', 'deepseek', 'gemini', 'higgsfield', 'kimi', 'openai', 'openrouter', 'xai']
    )
  })

  it.each([
    ['openai', 'https://api.openai.com/v1/models'],
    ['xai', 'https://api.x.ai/v1/models'],
    ['deepseek', 'https://api.deepseek.com/models'],
    ['kimi', 'https://api.moonshot.ai/v1/models'],
    ['openrouter', 'https://openrouter.ai/api/v1/key']
  ])('%s: GETs its fixed host with the trimmed key as a Bearer token', async (provider, url) => {
    respond(200, { data: [] })
    await expect(checkAiProviderKey(provider, '  sk-real  ')).resolves.toEqual({ ok: true })
    const call = lastCall()
    expect(call.url).toBe(url)
    expect(call.headers.Authorization).toBe('Bearer sk-real')
  })

  it('gemini: sends the key as a header, never in the URL', async () => {
    respond(200, { models: [] })
    await checkAiProviderKey('gemini', 'AIza-real')
    const call = lastCall()
    expect(call.url.startsWith('https://generativelanguage.googleapis.com/')).toBe(true)
    expect(call.url).not.toContain('AIza-real')
    expect(call.headers['x-goog-api-key']).toBe('AIza-real')
  })

  it('higgsfield: sends `Key id:secret`, and needs the secret', async () => {
    const missing = await rejection(checkAiProviderKey('higgsfield', 'kid'))
    expect(missing.statusCode).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()

    respond(404, { detail: 'Not found' })
    await expect(checkAiProviderKey('higgsfield', 'kid', ' ksecret ')).resolves.toEqual({ ok: true })
    const call = lastCall()
    expect(call.url.startsWith('https://api.higgsfield.ai/')).toBe(true)
    expect(call.headers.Authorization).toBe('Key kid:ksecret')
  })

  it('higgsfield: only 401/403 reject — the status lookup misses by design', async () => {
    respond(422, { detail: 'invalid id' })
    await expect(checkAiProviderKey('higgsfield', 'kid', 'ksecret')).resolves.toEqual({ ok: true })

    respond(401, { detail: 'Invalid credentials' })
    const err = await rejection(checkAiProviderKey('higgsfield', 'kid', 'ksecret'))
    expect(err.statusCode).toBe(401)
    expect(err.statusMessage).toBe('Higgsfield rejected the key — Invalid credentials')
  })

  it('reads a 400 (Gemini, xAI) the same as a 401: the key was rejected', async () => {
    respond(400, { code: 'invalid-argument', error: 'Incorrect API key provided.' })
    const err = await rejection(checkAiProviderKey('xai', 'xai-bad'))
    expect(err.statusCode).toBe(400)
    expect(err.statusMessage).toBe('xAI rejected the key — Incorrect API key provided.')
  })

  it('drops the generic fallback when the provider gave no reason', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 401 }))
    const err = await rejection(checkAiProviderKey('openrouter', 'sk-or-bad'))
    expect(err.statusMessage).toBe('OpenRouter rejected the key')
  })

  it('passes a provider outage through as an outage, not a bad key', async () => {
    respond(503, { error: { message: 'Service overloaded' } })
    const err = await rejection(checkAiProviderKey('openai', 'sk-real'))
    expect(err.statusCode).toBe(503)
    expect(err.statusMessage).toBe('Service overloaded')
  })

  it('refuses an unknown provider (or a prototype key) without any request', async () => {
    for (const provider of ['claude', 'https://evil.example', 'constructor', '__proto__']) {
      const err = await rejection(checkAiProviderKey(provider, 'k'))
      expect(err.statusCode).toBe(400)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses an empty key without any request', async () => {
    const err = await rejection(checkAiProviderKey('openai', '   '))
    expect(err.statusCode).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports a transport failure as a 502', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const err = await rejection(checkAiProviderKey('deepseek', 'sk-real'))
    expect(err.statusCode).toBe(502)
  })
})
