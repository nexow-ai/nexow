// The codegen transport picks a path from useApiKey's mode: platform → Nitro
// proxy via fetch; private → direct browser Anthropic client. Both boundaries are
// mocked so we can assert the branch selection and the streaming accumulation.

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Shared, controllable mock state. vi.hoisted guarantees these exist before the
// vi.mock factory below runs (the factory exports createBrowserAnthropic by value).
const h = vi.hoisted(() => {
  return {
    state: { mode: 'platform' as 'platform' | 'private', apiKey: '' },
    streamFn: vi.fn(),
    createMsgFn: vi.fn(),
    createBrowserAnthropic: vi.fn()
  }
})

vi.mock('~/composables/codegen/useApiKey', () => ({
  useApiKey: () => ({
    mode: { get value() { return h.state.mode } },
    apiKey: { get value() { return h.state.apiKey } }
  }),
  createBrowserAnthropic: h.createBrowserAnthropic
}))

import { streamCompletion, generateTitle } from '~/composables/codegen/useAnthropicStream'
import { AiStreamInterruptedError, AiUnavailableError, AuthRequiredError } from '~/codegen/credits'
import { ACTIVITY_MARKER as ACTIVITY } from '~/codegen/activity'

const enc = (s: string) => new TextEncoder().encode(s)

/** A minimal ReadableStream-style reader yielding the given text chunks. */
function fakeBody(chunks: string[]) {
  let i = 0
  return { getReader: () => ({ read: async () => (i < chunks.length ? { value: enc(chunks[i++]!), done: false } : { value: undefined, done: true }) }) }
}

/** A fake messages.stream() result: replays text deltas, then resolves. */
function fakeStream(deltas: string[]) {
  return fakeTurn(deltas, [{ type: 'text', text: deltas.join('') }])
}

/** A fake turn with explicit final content (e.g. a tool_use block to drive the
 *  loop into another round). Deltas replay during finalMessage, as the SDK does. */
function fakeTurn(deltas: string[], content: unknown[], usage?: unknown) {
  const handlers: Record<string, (d: string) => void> = {}
  return {
    on(event: string, cb: (d: string) => void) { handlers[event] = cb; return this },
    async finalMessage() {
      for (const d of deltas) handlers.text?.(d)
      return { content, usage }
    }
  }
}

beforeEach(() => {
  h.state.mode = 'platform'
  h.state.apiKey = ''
  h.streamFn.mockReset()
  h.createMsgFn.mockReset()
  h.createBrowserAnthropic.mockReset().mockResolvedValue({ messages: { stream: h.streamFn, create: h.createMsgFn } })
  vi.unstubAllGlobals()
})

const baseOpts = {
  model: 'claude-opus-4-8',
  system: 'SYS',
  userContent: 'USER',
  maxTokens: 64000,
  thinking: true,
  endpoint: '/api/widgets/generate',
  body: { prompt: 'hi' }
}

describe('streamCompletion — platform mode', () => {
  it('POSTs to the proxy, streams chunks to onText, and returns the full text', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, body: fakeBody(['AB', 'CD']), text: async () => '' }))
    vi.stubGlobal('fetch', fetchMock)
    const seen: string[] = []

    const result = await streamCompletion({ ...baseOpts, onText: (f) => seen.push(f) })

    expect(result).toBe('ABCD')
    expect(seen).toContain('AB')
    expect(seen[seen.length - 1]).toBe('ABCD')
    expect(fetchMock).toHaveBeenCalledWith('/api/widgets/generate', expect.objectContaining({ method: 'POST' }))
    expect(h.createBrowserAnthropic).not.toHaveBeenCalled()
  })

  it('throws the server error text on a non-ok response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, body: null, json: async () => ({ message: 'boom' }) })))
    await expect(streamCompletion({ ...baseOpts, onText: () => {} })).rejects.toThrow('boom')
  })

  it('throws AuthRequiredError on a 401 response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 401,
      body: null,
      text: async () => '{"statusCode":401,"statusMessage":"Sign in to use platform AI"}'
    })))
    await expect(streamCompletion({ ...baseOpts, onText: () => {} })).rejects.toBeInstanceOf(AuthRequiredError)
  })

  it('keeps only the final turn when the proxy emits a turn-reset marker (tool loop)', async () => {
    // A server-run tool loop separates a stray tool-turn line from the final code
    // with \f; the transport must discard everything up to the last one.
    const fetchMock = vi.fn(async () => ({
      ok: true,
      body: fakeBody(['(fetching the order doc)', '\f', 'export ', 'async function render(){}']),
      text: async () => ''
    }))
    vi.stubGlobal('fetch', fetchMock)
    const seen: string[] = []

    const result = await streamCompletion({ ...baseOpts, onText: (f) => seen.push(f) })

    expect(result).toBe('export async function render(){}')
    expect(seen[seen.length - 1]).toBe('export async function render(){}')
    expect(result).not.toContain('fetching the order doc')
  })

  it('strips the usage trailer from the text and reports it through onUsage', async () => {
    const trailer = '\x1f' + JSON.stringify({ inputTokens: 1200, outputTokens: 640, cacheReadTokens: 30, cacheWriteTokens: 8 })
    // The trailer may arrive split across chunks; no fragment of it may ever show.
    const fetchMock = vi.fn(async () => ({
      ok: true,
      body: fakeBody(['export code()', trailer.slice(0, 6), trailer.slice(6)]),
      text: async () => ''
    }))
    vi.stubGlobal('fetch', fetchMock)
    const seen: string[] = []
    const usages: unknown[] = []

    const result = await streamCompletion({ ...baseOpts, onText: (f) => seen.push(f), onUsage: (u) => usages.push(u) })

    expect(result).toBe('export code()')
    expect(seen[seen.length - 1]).toBe('export code()')
    expect(seen.every((f) => !f.includes('\x1f'))).toBe(true)
    expect(usages).toEqual([{ inputTokens: 1200, outputTokens: 640, cacheReadTokens: 30, cacheWriteTokens: 8 }])
  })

  it('treats a stream without a trailer as plain text (no onUsage call)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body: fakeBody(['just code']), text: async () => '' })))
    const onUsage = vi.fn()
    const result = await streamCompletion({ ...baseOpts, onText: () => {}, onUsage })
    expect(result).toBe('just code')
    expect(onUsage).not.toHaveBeenCalled()
  })

  // ─────────────── how the stream ENDED (the silent-failure class) ───────────────
  //
  // The proxy answers 200 the instant it opens its stream, so every failure after
  // that point reaches the browser as a 200 with a short body, never as a status.
  // Returning that as ordinary text is what made the widget builder "just break":
  // an empty string became a settled, successful turn, i.e. a blank assistant bubble
  // with a duration under it, no error and no Retry.

  it('re-types an in-band error record instead of returning the empty text before it', async () => {
    const record = ACTIVITY + JSON.stringify({ t: 'error', status: 503, code: 'ai_provider_unavailable' }) + '\n'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body: fakeBody([record]), text: async () => '' })))
    let caught: unknown
    try { await streamCompletion({ ...baseOpts, onText: () => {} }) } catch (e) { caught = e }
    expect(caught).toBeInstanceOf(AiUnavailableError)
    expect((caught as Error).message).not.toMatch(/credit balance/i)
  })

  it('re-types an in-band rate limit as the rate-limited flavour', async () => {
    const record = ACTIVITY + JSON.stringify({ t: 'error', status: 429, code: 'ai_provider_rate_limited' }) + '\n'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body: fakeBody([record]), text: async () => '' })))
    let caught: unknown
    try { await streamCompletion({ ...baseOpts, onText: () => {} }) } catch (e) { caught = e }
    expect((caught as AiUnavailableError).rateLimited).toBe(true)
  })

  it('throws on a stream that ends with nothing at all, rather than returning an empty turn', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body: fakeBody([]), text: async () => '' })))
    await expect(streamCompletion({ ...baseOpts, onText: () => {} })).rejects.toBeInstanceOf(AiStreamInterruptedError)
  })

  it('accepts an empty turn that carries the clean-finish marker', async () => {
    // `done` is the proxy saying "this is genuinely all there was", which is what
    // separates an intentional silence from a connection that died.
    const done = ACTIVITY + JSON.stringify({ t: 'done' }) + '\n'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body: fakeBody([done]), text: async () => '' })))
    await expect(streamCompletion({ ...baseOpts, onText: () => {} })).resolves.toBe('')
  })

  it('does not cry interruption over a turn that only produced widget code', async () => {
    // A build turn can emit its module through the `widget` record and say nothing in
    // prose — real output, empty text channel. Treating that as a dead stream would
    // throw away a widget the model actually wrote.
    const widget = ACTIVITY + JSON.stringify({ t: 'widget', code: 'export async function render(){}' }) + '\n'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body: fakeBody([widget]), text: async () => '' })))
    const codes: string[] = []
    await expect(
      streamCompletion({ ...baseOpts, onText: () => {}, onWidgetCode: (c) => codes.push(c) })
    ).resolves.toBe('')
    expect(codes).toEqual(['export async function render(){}'])
  })
})

describe('streamCompletion — private mode', () => {
  it('streams directly from the browser client and never calls fetch', async () => {
    h.state.mode = 'private'
    h.state.apiKey = 'sk-ant-1'
    h.streamFn.mockReturnValue(fakeStream(['Hel', 'lo']))
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const seen: string[] = []

    const result = await streamCompletion({ ...baseOpts, onText: (f) => seen.push(f) })

    expect(result).toBe('Hello')
    expect(seen).toEqual(['Hel', 'Hello'])
    expect(h.createBrowserAnthropic).toHaveBeenCalledWith('sk-ant-1')
    expect(h.streamFn).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'claude-opus-4-8',
        max_tokens: 64000,
        // display:'summarized' streams the reasoning summary (the fix for the blank
        // "frozen" pause); omitted/default 'omitted' emitted empty thinking blocks.
        thinking: { type: 'adaptive', display: 'summarized' },
        // System is sent as a cache-controlled content block for prompt caching (#37).
        system: [{ type: 'text', text: 'SYS', cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: 'USER' }]
      }),
      undefined
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('throws a helpful error when private mode has no key', async () => {
    h.state.mode = 'private'
    h.state.apiKey = ''
    await expect(streamCompletion({ ...baseOpts, onText: () => {} })).rejects.toThrow(/API key/i)
  })

  it('runs the retrieval tool loop in-browser, executing tools locally, never calling fetch', async () => {
    h.state.mode = 'private'
    h.state.apiKey = 'sk-ant-1'
    // Round 1: the model asks for a doc. Round 2: it emits the code.
    h.streamFn
      .mockReturnValueOnce(
        fakeTurn([], [{ type: 'tool_use', id: 'tu1', name: 'get_venue_doc', input: { path: 'oanda/OANDA.md' } }])
      )
      .mockReturnValueOnce(fakeTurn(['export ', 'function render(){}'], [{ type: 'text', text: 'x' }]))
    const executeTool = vi.fn(async () => 'DOC BODY')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const tools = [
      { name: 'get_venue_doc', description: 'd', input_schema: { type: 'object' as const, properties: {} } }
    ]

    const result = await streamCompletion({ ...baseOpts, tools, executeTool, onText: () => {} })

    expect(result).toBe('export function render(){}') // final turn only
    expect(executeTool).toHaveBeenCalledWith('get_venue_doc', { path: 'oanda/OANDA.md' })
    expect(h.streamFn).toHaveBeenCalledTimes(2) // tool round-trip + final
    expect(fetchMock).not.toHaveBeenCalled() // key never left the browser
  })
})

describe('streamCompletion — private mode usage', () => {
  it('reports the single-turn message usage through onUsage', async () => {
    h.state.mode = 'private'
    h.state.apiKey = 'sk-ant-1'
    h.streamFn.mockReturnValue(
      fakeTurn(['x'], [{ type: 'text', text: 'x' }], { input_tokens: 70, output_tokens: 30, cache_read_input_tokens: 5 })
    )
    const usages: unknown[] = []
    await streamCompletion({ ...baseOpts, onText: () => {}, onUsage: (u) => usages.push(u) })
    expect(usages).toEqual([{ inputTokens: 70, outputTokens: 30, cacheReadTokens: 5, cacheWriteTokens: 0 }])
  })

  it('reports per-turn usage from the in-browser tool loop', async () => {
    h.state.mode = 'private'
    h.state.apiKey = 'sk-ant-1'
    h.streamFn
      .mockReturnValueOnce(
        fakeTurn(
          [],
          [{ type: 'tool_use', id: 'tu1', name: 'get_venue_doc', input: { path: 'oanda/OANDA.md' } }],
          { input_tokens: 100, output_tokens: 10 }
        )
      )
      .mockReturnValueOnce(fakeTurn(['code'], [{ type: 'text', text: 'x' }], { input_tokens: 200, output_tokens: 90 }))
    const tools = [
      { name: 'get_venue_doc', description: 'd', input_schema: { type: 'object' as const, properties: {} } }
    ]
    const usages: unknown[] = []
    await streamCompletion({
      ...baseOpts,
      tools,
      executeTool: async () => 'DOC',
      onText: () => {},
      onUsage: (u) => usages.push(u)
    })
    expect(usages).toEqual([
      { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { inputTokens: 200, outputTokens: 90, cacheReadTokens: 0, cacheWriteTokens: 0 }
    ])
  })
})

describe('generateTitle', () => {
  it('platform mode reads the proxy JSON title', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ title: 'My Title' }) })))
    expect(await generateTitle('a btc chart')).toBe('My Title')
  })

  it('private mode derives + sanitizes the title from a direct call', async () => {
    h.state.mode = 'private'
    h.state.apiKey = 'sk-ant-1'
    h.createMsgFn.mockResolvedValue({ content: [{ type: 'text', text: '"BTC Candles."' }] })
    expect(await generateTitle('a btc chart')).toBe('BTC Candles')
  })

  it('returns empty string for blank input and never throws', async () => {
    expect(await generateTitle('   ')).toBe('')
  })

  it('private mode with no key falls back to a title built from the prompt', async () => {
    h.state.mode = 'private'
    h.state.apiKey = ''
    expect(await generateTitle('create a btc price chart')).toBe('Btc Price Chart')
  })

  it('falls back to the prompt when the model answers with a refusal', async () => {
    h.state.mode = 'private'
    h.state.apiKey = 'sk-ant-1'
    h.createMsgFn.mockResolvedValue({
      content: [{ type: 'text', text: "I cannot create a widget that scrapes private" }]
    })
    expect(await generateTitle('scrape gmail inboxes')).toBe('Scrape Gmail Inboxes')
  })

  it('falls back to the prompt when the proxy call fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })))
    expect(await generateTitle('ethereum gas tracker')).toBe('Ethereum Gas Tracker')
  })

  it('falls back to the prompt when the proxy returns no usable title', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ title: '' }) })))
    expect(await generateTitle('funding rate heatmap')).toBe('Funding Rate Heatmap')
  })
})
