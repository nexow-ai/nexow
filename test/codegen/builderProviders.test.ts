// @vitest-environment node
//
// Private-mode builds on DeepSeek / Grok / OpenRouter (app/codegen/builderProviders.ts):
// their Anthropic-compatible endpoints take the core Messages protocol, not
// Anthropic's extensions. These tests pin what the compatibility client strips and
// what it keeps — a stray `thinking` or server tool is a 400 on every build.

import { describe, it, expect, vi } from 'vitest'
import {
  BUILDER_PROVIDERS,
  builderClientOptions,
  compatClient,
  isBuilderModelId,
  sanitizeRequest
} from '~/codegen/builderProviders'

const deepseek = BUILDER_PROVIDERS.deepseek
const openrouter = BUILDER_PROVIDERS.openrouter

/** A request shaped like widgetRequestBase builds for Claude. */
function claudeRequest(): Record<string, unknown> {
  return {
    model: 'claude-sonnet-5-5',
    max_tokens: 64000,
    thinking: { type: 'adaptive', display: 'summarized' },
    output_config: { effort: 'high' },
    speed: 'fast',
    betas: ['fast-mode-2026-02-01'],
    system: [{ type: 'text', text: 'You build widgets.', cache_control: { type: 'ephemeral', ttl: '1h' } }],
    tools: [
      { name: 'write_widget', description: 'Write it', input_schema: { type: 'object' }, eager_input_streaming: true, cache_control: { type: 'ephemeral' } },
      { type: 'web_search_20260209', name: 'web_search', allowed_callers: ['direct'] }
    ],
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'stable', cache_control: { type: 'ephemeral' } }] },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'hmm', signature: 'sig' },
          { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} },
          { type: 'web_search_tool_result', tool_use_id: 's1', content: [] },
          { type: 'tool_use', id: 't1', name: 'write_widget', input: { code: 'x' } }
        ]
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'ok', cache_control: { type: 'ephemeral' } }] }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'only this', signature: 's' }] }
    ]
  }
}

describe('builder providers', () => {
  it('only lists providers whose Anthropic-compatible API a browser can call', () => {
    expect(Object.keys(BUILDER_PROVIDERS).sort()).toEqual(['anthropic', 'deepseek', 'openrouter', 'xai'])
    expect(BUILDER_PROVIDERS.anthropic.baseURL).toBe('https://api.anthropic.com')
    expect(BUILDER_PROVIDERS.deepseek.baseURL).toBe('https://api.deepseek.com/anthropic')
    expect(BUILDER_PROVIDERS.xai.baseURL).toBe('https://api.x.ai')
    expect(BUILDER_PROVIDERS.openrouter.baseURL).toBe('https://openrouter.ai/api')
    for (const spec of Object.values(BUILDER_PROVIDERS)) {
      expect(isBuilderModelId(spec.defaultModel), spec.label).toBe(true)
      expect(spec.models, spec.label).toContain(spec.defaultModel)
    }
  })

  it('sends DeepSeek/xAI the key as x-api-key, and OpenRouter a bearer token without the headers its CORS refuses', () => {
    expect(builderClientOptions(deepseek, 'sk-ds')).toEqual({
      baseURL: 'https://api.deepseek.com/anthropic',
      dangerouslyAllowBrowser: true,
      apiKey: 'sk-ds'
    })
    expect(builderClientOptions(openrouter, 'sk-or')).toEqual({
      baseURL: 'https://openrouter.ai/api',
      dangerouslyAllowBrowser: true,
      apiKey: null,
      authToken: 'sk-or',
      defaultHeaders: { 'anthropic-version': null, 'anthropic-dangerous-direct-browser-access': null }
    })
  })

  it('strips every Anthropic extension and keeps the protocol', () => {
    const out = sanitizeRequest(claudeRequest(), deepseek, 'deepseek-chat')
    expect(Object.keys(out).sort()).toEqual(['max_tokens', 'messages', 'model', 'system', 'tools'])
    expect(out.model).toBe('deepseek-chat')
    // deepseek-chat's output ceiling; deepseek-reasoner's is higher.
    expect(out.max_tokens).toBe(8192)
    expect(sanitizeRequest(claudeRequest(), deepseek, 'deepseek-reasoner').max_tokens).toBe(64000)
    expect(out.system).toEqual([{ type: 'text', text: 'You build widgets.' }])
    // The custom tool survives, bare; the server tool is gone.
    expect(out.tools).toEqual([{ name: 'write_widget', description: 'Write it', input_schema: { type: 'object' } }])
    const messages = out.messages as { role: string; content: Record<string, unknown>[] }[]
    expect(messages[0]!.content).toEqual([{ type: 'text', text: 'stable' }])
    // Thinking + web-search blocks dropped; the real tool call kept.
    expect(messages[1]!.content).toEqual([{ type: 'tool_use', id: 't1', name: 'write_widget', input: { code: 'x' } }])
    // Nested cache_control inside a tool_result is stripped too.
    expect(messages[2]!.content).toEqual([{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'ok' }] }])
    // A turn that was only a thinking trace still says something.
    expect(messages[3]!.content).toEqual([{ type: 'text', text: '…' }])
  })

  it('drops tool_choice along with the tools when none survive', () => {
    const out = sanitizeRequest({
      model: 'x', max_tokens: 10, messages: [],
      tools: [{ type: 'web_search_20260209', name: 'web_search' }],
      tool_choice: { type: 'auto' }
    }, openrouter, 'openai/gpt-5.6-terra')
    expect(out).not.toHaveProperty('tools')
    expect(out).not.toHaveProperty('tool_choice')
    // No ceiling configured for OpenRouter.
    expect(out.max_tokens).toBe(10)
  })

  it('forwards stream/create (and the beta surface) sanitised, and answers a prewarm locally', async () => {
    const inner = {
      messages: {
        create: vi.fn(async (p: Record<string, unknown>) => ({ content: [], usage: {}, model: p.model })),
        stream: vi.fn((p: Record<string, unknown>) => ({ params: p }))
      }
    }
    const client = compatClient(inner, deepseek, 'deepseek-reasoner')

    const streamed = client.beta.messages.stream({ ...claudeRequest() }, { signal: undefined }) as { params: Record<string, unknown> }
    expect(streamed.params.model).toBe('deepseek-reasoner')
    expect(streamed.params).not.toHaveProperty('betas')
    expect(streamed.params).not.toHaveProperty('thinking')

    await client.messages.create({ model: 'claude-haiku-4-5', max_tokens: 50, messages: [{ role: 'user', content: 'title' }] })
    expect(inner.messages.create.mock.calls[0]![0]).toMatchObject({ model: 'deepseek-reasoner', max_tokens: 50 })

    const prewarm = (await client.messages.create({ model: 'x', max_tokens: 0, messages: [] })) as { usage: Record<string, number> }
    expect(prewarm.usage.input_tokens).toBe(0)
    expect(inner.messages.create).toHaveBeenCalledTimes(1)
  })
})
