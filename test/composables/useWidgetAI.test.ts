import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { useWidgetAI } from '~/composables/codegen/useWidgetAI'
import { useAiModel } from '~/composables/ai/useAiModel'
import { ACTIVITY_MARKER } from '~/codegen/activity'

/** A real proxy ends every finished turn with the clean-finish record; a body without it is
 *  a connection that died mid-turn, which the transport refuses to hand back as a result. */
const DONE = ACTIVITY_MARKER + JSON.stringify({ t: 'done' }) + '\n'

// These cases exercise the platform (Nitro proxy / fetch) codegen path: pin the
// builder's pick to a Nexow model (another test may have left an own-key pick).
beforeEach(() => {
  useAiModel('builder').ref.value = 'nexow:anthropic/claude-haiku-5.5'
})

// Build a fake Response whose body streams the given string chunks, mirroring the
// ReadableStream reader API generate() consumes (getReader().read()).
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
            i < queue.length
              ? { value: queue[i++], done: false }
              : { value: undefined, done: true }
        }
      }
    },
    text: async () => ''
  }
}

describe('useWidgetAI.generate', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses a deterministic host embed for Forex Factory Calendar requests', async () => {
    const fetchMock = vi.fn<(...args: any[]) => any>()
    vi.stubGlobal('fetch', fetchMock)
    const { generate, streamedCode, generating, error } = useWidgetAI('w-ai')

    const { code, usage } = await generate({
      prompt: 'make a Forex Factory Calendar widget',
      previousCode: 'export async function render(ctx) { ctx.mount.textContent = "Embedded Forex Factory calendar." }'
    })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(usage).toBeNull()
    expect(code).toContain('ctx.embed.web')
    expect(code).toContain('https://www.forexfactory.com/calendar')
    expect(streamedCode.value).toBe(code)
    expect(generating.value).toBe(false)
    expect(error.value).toBeNull()
  })

  it('resolves with the sanitized concatenation of streamed chunks', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => streamingResponse(['```js\nconst a', ' = 1\n```']))
    )
    const { generate, streamedCode, generating, error } = useWidgetAI('w-ai')

    const { code, usage } = await generate({ prompt: 'make a widget' })

    expect(code).toBe('const a = 1')
    expect(usage).toBeNull() // plain text stream carried no usage trailer
    expect(streamedCode.value).toBe('const a = 1')
    expect(generating.value).toBe(false)
    expect(error.value).toBeNull()
  })

  it('streams partial output into streamedCode before resolving', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => streamingResponse(['foo', 'bar'])))
    const { generate, streamedCode } = useWidgetAI('w-ai')

    const { code } = await generate({ prompt: 'x' })

    // Un-fenced text passes through; final value is the full concatenation.
    expect(code).toBe('foobar')
    expect(streamedCode.value).toBe('foobar')
  })

  it('throws and records the error on a non-ok response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (..._args: any[]) => ({
        ok: false,
        status: 500,
        body: null,
        json: async () => ({ message: 'boom' })
      }))
    )
    const { generate, error, generating } = useWidgetAI('w-ai')

    await expect(generate({ prompt: 'x' })).rejects.toThrow('boom')
    expect(error.value).toBe('boom')
    expect(generating.value).toBe(false)
  })

  it('repairs once when the code targets a provider with no adapter', async () => {
    let call = 0
    const fetchMock = vi.fn(async (..._args: any[]) => {
      call += 1
      return call === 1
        ? streamingResponse(["ctx.data.history({ provider: 'coinbase' })"]) // hallucinated venue
        : streamingResponse(["ctx.data.history({ provider: 'binance' })"]) // repaired
    })
    vi.stubGlobal('fetch', fetchMock)
    const { generate, streamedCode } = useWidgetAI('w-ai')

    const { code } = await generate({
      prompt: 'a btc chart',
      providers: [{ id: 'binance', name: 'Binance', connected: true }]
    })

    expect(call).toBe(2) // initial pass + one repair pass
    expect(code).toContain("provider: 'binance'")
    expect(streamedCode.value).toContain("provider: 'binance'")
    // The repair pass restates the problem to the model.
    const repairBody = JSON.parse((fetchMock.mock.calls[1]![1] as any).body)
    expect(repairBody.previousCode).toContain("provider: 'coinbase'")
    expect(repairBody.prompt).toContain("'coinbase'")
  })

  it('does not repair clean code (single pass)', async () => {
    let call = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (..._args: any[]) => {
        call += 1
        return streamingResponse(["export async function render(ctx){ ctx.data.history({ provider: 'binance' }) }"])
      })
    )
    const { generate } = useWidgetAI('w-ai')

    const { code } = await generate({
      prompt: 'a btc chart',
      providers: [{ id: 'binance', name: 'Binance', connected: true }]
    })

    expect(call).toBe(1)
    expect(code).toContain("provider: 'binance'")
  })

  it('keeps the first attempt when the repair pass does not improve it', async () => {
    let call = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (..._args: any[]) => {
        call += 1
        // Both passes return the same broken code → repair is not an improvement.
        return streamingResponse(["ctx.data.history({ provider: 'coinbase' })"])
      })
    )
    const { generate } = useWidgetAI('w-ai')

    const { code } = await generate({
      prompt: 'a btc chart',
      providers: [{ id: 'binance', name: 'Binance', connected: true }]
    })

    expect(call).toBe(2) // it tried once
    expect(code).toContain("provider: 'coinbase'") // but kept the first attempt
  })

  it('clears prior error/state at the start of a new generate call', async () => {
    // First call fails and sets error.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (..._args: any[]) => ({ ok: false, status: 500, body: null, json: async () => ({ message: 'first fail' }) }))
    )
    const ai = useWidgetAI('w-ai')
    await expect(ai.generate({ prompt: 'x' })).rejects.toThrow('first fail')
    expect(ai.error.value).toBe('first fail')

    // Second call succeeds and resets error + streamedCode.
    vi.stubGlobal('fetch', vi.fn(async () => streamingResponse(['ok()'])))
    const { code } = await ai.generate({ prompt: 'y' })
    expect(code).toBe('ok()')
    expect(ai.error.value).toBeNull()
  })
})

describe('useWidgetAI.generateTitle', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('posts the prompt and returns the trimmed title from the JSON response', async () => {
    const fetchMock = vi.fn(async (..._args: any[]) => ({
      ok: true,
      json: async () => ({ title: '  BTC Candles  ' })
    }))
    vi.stubGlobal('fetch', fetchMock)
    const { generateTitle } = useWidgetAI('w-ai')

    const title = await generateTitle('a btc candlestick chart')

    expect(title).toBe('BTC Candles')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/widgets/title',
      expect.objectContaining({ method: 'POST' })
    )
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as any).body)
    // The widget id files the title's spend under this widget in its Stats tab.
    expect(body).toEqual({ prompt: 'a btc candlestick chart', widgetId: 'w-ai' })
  })

  it('returns an empty string without fetching when the prompt is blank', async () => {
    const fetchMock = vi.fn<(...args: any[]) => any>()
    vi.stubGlobal('fetch', fetchMock)
    const { generateTitle } = useWidgetAI('w-ai')

    expect(await generateTitle('   ')).toBe('')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns an empty string on a non-ok response', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => ({ ok: false, status: 500, json: async () => ({}) })))
    const { generateTitle } = useWidgetAI('w-ai')
    expect(await generateTitle('x')).toBe('')
  })

  it('returns an empty string when the request throws', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (..._args: any[]) => {
        throw new Error('network down')
      })
    )
    const { generateTitle } = useWidgetAI('w-ai')
    expect(await generateTitle('x')).toBe('')
  })
})
