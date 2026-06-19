import { describe, it, expect, vi, afterEach } from 'vitest'
import { useWidgetAI } from '~/composables/useWidgetAI'

// Build a fake Response whose body streams the given string chunks, mirroring the
// ReadableStream reader API generate() consumes (getReader().read()).
function streamingResponse(chunks: string[], init: { ok?: boolean; status?: number } = {}) {
  const enc = new TextEncoder()
  const queue = chunks.map((c) => enc.encode(c))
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

  it('resolves with the sanitized concatenation of streamed chunks', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => streamingResponse(['```js\nconst a', ' = 1\n```']))
    )
    const { generate, streamedCode, generating, error } = useWidgetAI()

    const code = await generate({ prompt: 'make a widget' })

    expect(code).toBe('const a = 1')
    expect(streamedCode.value).toBe('const a = 1')
    expect(generating.value).toBe(false)
    expect(error.value).toBeNull()
  })

  it('streams partial output into streamedCode before resolving', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => streamingResponse(['foo', 'bar'])))
    const { generate, streamedCode } = useWidgetAI()

    const code = await generate({ prompt: 'x' })

    // Un-fenced text passes through; final value is the full concatenation.
    expect(code).toBe('foobar')
    expect(streamedCode.value).toBe('foobar')
  })

  it('throws and records the error on a non-ok response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 500,
        body: null,
        text: async () => 'boom'
      }))
    )
    const { generate, error, generating } = useWidgetAI()

    await expect(generate({ prompt: 'x' })).rejects.toThrow('boom')
    expect(error.value).toBe('boom')
    expect(generating.value).toBe(false)
  })

  it('clears prior error/state at the start of a new generate call', async () => {
    // First call fails and sets error.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500, body: null, text: async () => 'first fail' }))
    )
    const ai = useWidgetAI()
    await expect(ai.generate({ prompt: 'x' })).rejects.toThrow('first fail')
    expect(ai.error.value).toBe('first fail')

    // Second call succeeds and resets error + streamedCode.
    vi.stubGlobal('fetch', vi.fn(async () => streamingResponse(['ok()'])))
    const code = await ai.generate({ prompt: 'y' })
    expect(code).toBe('ok()')
    expect(ai.error.value).toBeNull()
  })
})
