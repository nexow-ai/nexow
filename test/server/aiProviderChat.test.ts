// @vitest-environment node
//
// The one transport behind `ctx.ai.chat({ provider })` (server/utils/aiProviderChat.ts):
// a fixed OpenAI-compatible URL per provider, text-only turns, and usage mapped
// onto the platform's TokenUsage without double-counting cached prompt tokens.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  AI_CHAT_ENDPOINTS,
  AI_CHAT_PROVIDERS,
  AiProviderChatError,
  completeWithProvider,
  isProviderModelId,
  toChatTurns,
  usageFromCompletion
} from '~~/server/utils/aiProviderChat'
import { AI_KEY_CHECKS } from '~~/server/utils/aiProviderKeys'
import { AI_CHAT_PROVIDER_IDS } from '~/widgets/apps/manifest'

const fetchMock = vi.fn()
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

describe('aiProviderChat', () => {
  it('serves exactly the providers app.json may declare, all of them key-checkable', () => {
    expect([...AI_CHAT_PROVIDERS].sort()).toEqual([...AI_CHAT_PROVIDER_IDS].sort())
    for (const id of AI_CHAT_PROVIDERS) {
      expect(AI_KEY_CHECKS[id], id).toBeTruthy()
      expect(AI_CHAT_ENDPOINTS[id].url.startsWith('https://'), id).toBe(true)
    }
  })

  it('accepts real model ids and nothing that could reshape the request', () => {
    for (const ok of ['gpt-4.1-mini', 'gemini-2.5-flash', 'openai/gpt-4o', 'moonshotai/kimi-k2:free', 'deepseek-chat']) {
      expect(isProviderModelId(ok), ok).toBe(true)
    }
    for (const bad of ['', ' gpt', 'a b', '../x', '-x', 'x'.repeat(200), 42]) {
      expect(isProviderModelId(bad), String(bad)).toBe(false)
    }
  })

  it('flattens text blocks and refuses anything else', () => {
    expect(toChatTurns([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }
    ])).toEqual([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'a\nb' }])
    expect(() => toChatTurns([{ role: 'user', content: [{ type: 'tool_use', id: 't' }] }])).toThrow(AiProviderChatError)
  })

  it('splits cached prompt tokens out of input, as TokenUsage counts them', () => {
    expect(usageFromCompletion({ usage: { prompt_tokens: 100, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 40 } } }))
      .toEqual({ inputTokens: 60, outputTokens: 9, cacheReadTokens: 40, cacheWriteTokens: 0 })
    expect(usageFromCompletion({})).toEqual({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
  })

  it("reaches Gemini through its OpenAI-compatible surface with a Bearer key", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'length' }] }), { status: 200 }))
    const r = await completeWithProvider({ provider: 'gemini', apiKey: 'AIza-k', model: 'gemini-2.5-flash', messages: [{ role: 'user', content: 'hi' }], maxTokens: 50 })
    expect(r).toMatchObject({ text: 'ok', stopReason: 'max_tokens' })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer AIza-k')
    expect(JSON.parse(String(init.body))).toMatchObject({ max_tokens: 50 })
  })

  it('names the provider and status when an error body has no message', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 500 }))
    await expect(completeWithProvider({ provider: 'kimi', apiKey: 'k', model: 'kimi-k2', messages: [{ role: 'user', content: 'x' }], maxTokens: 5 }))
      .rejects.toThrow('Moonshot: HTTP 500')
  })
})
