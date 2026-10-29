// @vitest-environment node
//
// The AI tab's adapters (app/connections/providers/lib/ai.ts): what Add sends to
// the key check, what it refuses to send, and the message the connect form shows
// when the provider says no.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PROVIDERS } from '~/connections/providers'
import { getVenue } from '~/connections/connectionCatalog'

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('$fetch', fetchMock)
})

const KEYED_AI = ['openai', 'gemini', 'xai', 'deepseek', 'kimi', 'openrouter', 'higgsfield']

describe('AI provider adapters', () => {
  it('registers every AI venue, keyed, with no data surface', () => {
    for (const id of [...KEYED_AI, 'anthropic']) {
      const p = PROVIDERS[id]
      expect(p, id).toBeTruthy()
      expect(getVenue(id)?.kind, id).toBe('ai')
      expect(p!.requiresKey, id).toBe(true)
      expect(() => p!.fetchHistory({ symbol: 'X', interval: '1h' } as never, null), id).toThrow(/AI model provider|codegen key/)
    }
  })

  it('Claude runs no connect-time check of its own — its panel tests the BYOK key', () => {
    expect(PROVIDERS.anthropic!.validate).toBeUndefined()
  })

  it.each(KEYED_AI.filter((id) => id !== 'higgsfield'))('%s: Add checks the trimmed key through /api/connections/ai', async (id) => {
    fetchMock.mockResolvedValue({ ok: true })
    await expect(PROVIDERS[id]!.validate!({ apiKey: '  k-123  ', meta: {} })).resolves.toEqual({})
    expect(fetchMock).toHaveBeenCalledWith('/api/connections/ai', {
      method: 'POST',
      body: { provider: id, apiKey: 'k-123' }
    })
  })

  it('higgsfield: sends the key ID and the secret, and needs both', async () => {
    const hf = PROVIDERS.higgsfield!
    await expect(hf.validate!({ apiKey: 'kid', meta: {} })).rejects.toThrow('Higgsfield API key secret is required')
    expect(fetchMock).not.toHaveBeenCalled()

    fetchMock.mockResolvedValue({ ok: true })
    await hf.validate!({ apiKey: 'kid', meta: { apiKey: 'kid', secret: ' ksecret ' } })
    expect(fetchMock).toHaveBeenCalledWith('/api/connections/ai', {
      method: 'POST',
      body: { provider: 'higgsfield', apiKey: 'kid', secret: 'ksecret' }
    })
  })

  it('refuses an empty key before any request', async () => {
    await expect(PROVIDERS.openai!.validate!({ apiKey: '  ', meta: {} })).rejects.toThrow('OpenAI API key is required')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("shows the provider's reason, not ofetch's request wrapper", async () => {
    fetchMock.mockRejectedValue(Object.assign(new Error('[POST] "/api/connections/ai": 401 Unauthorized'), {
      data: { statusCode: 401, message: 'OpenAI rejected the key — Incorrect API key provided' }
    }))
    await expect(PROVIDERS.openai!.validate!({ apiKey: 'sk-bad', meta: {} })).rejects.toThrow(
      /^OpenAI rejected the key — Incorrect API key provided$/
    )
  })
})
