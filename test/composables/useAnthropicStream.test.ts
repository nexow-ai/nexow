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

vi.mock('~/composables/useApiKey', () => ({
  useApiKey: () => ({
    mode: { get value() { return h.state.mode } },
    apiKey: { get value() { return h.state.apiKey } }
  }),
  createBrowserAnthropic: h.createBrowserAnthropic
}))

import { streamCompletion, generateTitle } from '~/composables/useAnthropicStream'

const enc = (s: string) => new TextEncoder().encode(s)

/** A minimal ReadableStream-style reader yielding the given text chunks. */
function fakeBody(chunks: string[]) {
  let i = 0
  return { getReader: () => ({ read: async () => (i < chunks.length ? { value: enc(chunks[i++]), done: false } : { value: undefined, done: true }) }) }
}

/** A fake messages.stream() result: replays text deltas, then resolves. */
function fakeStream(deltas: string[]) {
  const handlers: Record<string, (d: string) => void> = {}
  return {
    on(event: string, cb: (d: string) => void) { handlers[event] = cb; return this },
    async finalMessage() {
      for (const d of deltas) handlers.text?.(d)
      return { content: [{ type: 'text', text: deltas.join('') }] }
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
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, body: null, text: async () => 'boom' })))
    await expect(streamCompletion({ ...baseOpts, onText: () => {} })).rejects.toThrow('boom')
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
    expect(h.streamFn).toHaveBeenCalledWith(expect.objectContaining({
      model: 'claude-opus-4-8',
      system: 'SYS',
      messages: [{ role: 'user', content: 'USER' }]
    }))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('throws a helpful error when private mode has no key', async () => {
    h.state.mode = 'private'
    h.state.apiKey = ''
    await expect(streamCompletion({ ...baseOpts, onText: () => {} })).rejects.toThrow(/API key/i)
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

  it('private mode with no key yields empty string', async () => {
    h.state.mode = 'private'
    h.state.apiKey = ''
    expect(await generateTitle('something')).toBe('')
  })
})
