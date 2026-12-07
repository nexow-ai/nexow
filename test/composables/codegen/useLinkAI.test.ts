// Link codegen (the glue module that wires two widgets together). This mirrors
// useWidgetAI's contract but has its own cancellation story, which is the part worth
// protecting: the composable owns ONE instance-local AbortController, a new generate()
// must cancel the previous run, and — the load-bearing comment in the source — a
// CANCEL MUST NOT LOOK LIKE AN ERROR. useLinks.generate() decides whether to save a
// version by reading `error`, so recording an abort there would turn "the user pressed
// Stop" into a visible failure (and, worse, a saved half-generated link).
//
// The real transport (useAnthropicStream) is exercised end to end over a stubbed
// fetch, so the platform request shape, the streamed-text plumbing, the usage trailer
// and the fence stripping are all real.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useLinkAI, type LinkGenerateInput } from '~/composables/codegen/useLinkAI'
import { useAiModel } from '~/composables/ai/useAiModel'
import { encodeUsageTrailer } from '~/codegen/usage'
import { ACTIVITY_MARKER } from '~/codegen/activity'

/** A real proxy ends every finished turn with the clean-finish record; a body without it is
 *  a connection that died mid-turn, which the transport refuses to hand back as a result. */
const DONE = ACTIVITY_MARKER + JSON.stringify({ t: 'done' }) + '\n'

// A Nexow model (platform): an own-key pick would throw "no API key" long before the
// fetch stub is reached (same reason useWidgetAI.test.ts pins the pick).
beforeEach(() => {
  useAiModel('builder').ref.value = 'nexow:anthropic/claude-haiku-5.5'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function input(overrides: Partial<LinkGenerateInput> = {}): LinkGenerateInput {
  return {
    prompt: 'forward the symbol',
    bidirectional: false,
    source: { code: 'export async function render(ctx){ ctx.emit("symbol", "BTCUSDT") }' },
    target: { code: 'export async function render(ctx){ ctx.on("symbol", () => {}) }' },
    ...overrides
  }
}

/** A Response whose body streams the given string chunks, like the proxy route. */
function streamingResponse(chunks: string[], init: { ok?: boolean; status?: number } = {}) {
  const enc = new TextEncoder()
  const queue = [...chunks, DONE].map((c) => enc.encode(c))
  let i = 0
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    body: {
      getReader() {
        return {
          read: async () =>
            i < queue.length ? { value: queue[i++], done: false } : { value: undefined, done: true }
        }
      }
    },
    text: async () => '',
    json: async () => ({})
  }
}

/** A fetch that never resolves on its own — it only settles when the signal aborts. */
/** A request that never answers until it is aborted. Like real fetch, a signal that is
 *  ALREADY aborted rejects at once (the transport may await before it calls fetch). */
function hangingFetch() {
  return vi.fn((_url: string, init?: { signal?: AbortSignal }) => abortableHang(init?.signal))
}

function abortableHang(signal?: AbortSignal): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    const abort = () => reject(new DOMException('Aborted', 'AbortError'))
    if (signal?.aborted) return abort()
    signal?.addEventListener('abort', abort)
  })
}

describe('useLinkAI.generate', () => {
  it('resolves with the fence-stripped concatenation of the streamed chunks', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => streamingResponse(['```js\nexport function con', 'nect(ctx){}\n```'])))
    const { generate, streamedCode, generating, error } = useLinkAI()

    const { code, usage } = await generate(input())

    expect(code).toBe('export function connect(ctx){}')
    expect(streamedCode.value).toBe(code)
    expect(usage).toBeNull() // no trailer on the wire
    expect(generating.value).toBe(false)
    expect(error.value).toBeNull()
  })

  it('posts the whole generate input to the links route, with the selected model', async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => streamingResponse(['export function connect(){}']))
    vi.stubGlobal('fetch', fetchMock)
    const { generate } = useLinkAI()

    const req = input({ bidirectional: true, previousCode: 'old()', history: [{ prompt: 'first go' }] })
    await generate(req)

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/links/generate')
    const init = fetchMock.mock.calls[0]![1] as { method: string; body: string }
    expect(init.method).toBe('POST')
    const body = JSON.parse(init.body) as Record<string, unknown>
    expect(body.prompt).toBe('forward the symbol')
    expect(body.bidirectional).toBe(true)
    expect(body.previousCode).toBe('old()')
    expect(body.history).toEqual([{ prompt: 'first go' }])
    expect(typeof body.model).toBe('string')
  })

  it('publishes the partial module into streamedCode while the run is still open', async () => {
    const chunks = ['export function ', 'connect(){}', DONE]
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    let i = 0
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => {
            if (i === 1) await gate // hold the stream open after the first chunk
            return i < chunks.length
              ? { value: new TextEncoder().encode(chunks[i++]!), done: false }
              : { value: undefined, done: true }
          }
        })
      },
      text: async () => '',
      json: async () => ({})
    })))
    const { generate, streamedCode, generating } = useLinkAI()

    const p = generate(input())
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(generating.value).toBe(true)
    expect(streamedCode.value).toBe('export function ')

    release()
    const { code } = await p
    expect(code).toBe('export function connect(){}')
    expect(streamedCode.value).toBe(code)
    expect(generating.value).toBe(false)
  })

  it('reports the tokens the run spent from the stream trailer', async () => {
    const usageBlob = { inputTokens: 120, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 8 }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => streamingResponse(['export function connect(){}', encodeUsageTrailer(usageBlob)]))
    )
    const { generate } = useLinkAI()

    const { code, usage } = await generate(input())

    expect(code).toBe('export function connect(){}')
    expect(usage).toEqual(usageBlob)
  })

  it('records the message and rethrows on a failed request', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500, body: null, json: async () => ({ message: 'boom' }) }))
    )
    const { generate, generating, error } = useLinkAI()

    await expect(generate(input())).rejects.toThrow('boom')
    expect(error.value).toBe('boom')
    expect(generating.value).toBe(false)
  })

  it('clears a previous failure when a new run starts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500, body: null, json: async () => ({ message: 'first fail' }) }))
    )
    const ai = useLinkAI()
    await expect(ai.generate(input())).rejects.toThrow('first fail')
    expect(ai.error.value).toBe('first fail')

    vi.stubGlobal('fetch', vi.fn(async () => streamingResponse(['export function connect(){}'])))
    const { code } = await ai.generate(input())
    expect(code).toBe('export function connect(){}')
    expect(ai.error.value).toBeNull()
    expect(ai.streamedCode.value).toBe(code)
  })
})

describe('useLinkAI cancellation', () => {
  it('abort() rejects the run but leaves error null — a Stop is not a failure', async () => {
    vi.stubGlobal('fetch', hangingFetch())
    const { generate, abort, error, generating } = useLinkAI()

    const p = generate(input())
    await Promise.resolve() // let generate() reach the transport
    abort()

    await expect(p).rejects.toThrow()
    // useLinks.generate() reads `error` to decide whether to save a version; a
    // recorded error here would surface a cancel as a broken link.
    expect(error.value).toBeNull()
    expect(generating.value).toBe(false)
  })

  it('a second generate() cancels the first, and the superseded run stays silent', async () => {
    let call = 0
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      call += 1
      if (call === 1) return abortableHang(init?.signal)
      return Promise.resolve(streamingResponse(['export function connect(){}']))
    }))
    const ai = useLinkAI()

    const first = ai.generate(input({ prompt: 'first' }))
    await Promise.resolve()
    const second = ai.generate(input({ prompt: 'second' }))

    await expect(first).rejects.toThrow()
    // Being superseded is not a failure the editor should surface either.
    expect(ai.error.value).toBeNull()

    const { code } = await second
    expect(code).toBe('export function connect(){}')
    expect(ai.error.value).toBeNull()
  })

  it('abort() after a completed run is a no-op', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => streamingResponse(['export function connect(){}'])))
    const { generate, abort, error } = useLinkAI()

    await generate(input())
    expect(() => abort()).not.toThrow()
    expect(error.value).toBeNull()
  })
})

describe('useLinkAI.generateTitle', () => {
  it('re-exports the shared titler: posts the prompt and trims the answer', async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => ({ ok: true, json: async () => ({ title: '  Symbol relay  ' }) }))
    vi.stubGlobal('fetch', fetchMock)
    const { generateTitle } = useLinkAI()

    expect(await generateTitle('forward the symbol')).toBe('Symbol relay')
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/widgets/title')
  })

  it('never throws — an offline titling falls back to the prompt\'s own words', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    const { generateTitle } = useLinkAI()
    expect(await generateTitle('forward the symbol')).toBe('Forward The Symbol')
  })
})
