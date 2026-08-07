// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createPlatformAnthropic } from '~/copilot/copilotPlatformClient'
import {
  AiStreamInterruptedError,
  AiUnavailableError,
  AuthRequiredError,
  InsufficientCreditsError
} from '~/codegen/credits'

/** Serialize a list of frames as the NDJSON the server route emits. */
function ndjson(frames: unknown[]): string {
  return frames.map((f) => JSON.stringify(f)).join('\n') + '\n'
}

async function drain(stream: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = []
  for await (const ev of stream) out.push(ev)
  return out
}

afterEach(() => { vi.restoreAllMocks() })

describe('createPlatformAnthropic', () => {
  it('POSTs to the platform route, yields each stream event, and resolves finalMessage from __final', async () => {
    const frames = [
      { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi' } },
      { type: 'content_block_stop', index: 0 },
      { type: '__final', message: { content: [{ type: 'text', text: 'Hi' }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 2 } } }
    ]
    const fetchMock = vi.fn(async (..._args: any[]) => new Response(ndjson(frames), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const client = createPlatformAnthropic()
    const stream = client.messages.stream({ model: 'claude-opus-4-8', messages: [{ role: 'user', content: 'hi' }] })
    const got = await drain(stream) as { type: string }[]
    const final = await stream.finalMessage() as { stop_reason: string; usage: { output_tokens: number } }

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]! as [string, { method: string; body: string }]
    expect(url).toBe('/api/copilot/stream')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body).model).toBe('claude-opus-4-8')

    // The __final frame is consumed by finalMessage(), not yielded to the loop.
    expect(got.map((e) => e.type)).toEqual(['content_block_start', 'content_block_delta', 'content_block_stop'])
    expect(final.stop_reason).toBe('end_turn')
    expect(final.usage.output_tokens).toBe(2)
  })

  it('throws InsufficientCreditsError carrying the balance on a 402', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => new Response(JSON.stringify({ data: { balance: 7 } }), { status: 402 })))
    const stream = createPlatformAnthropic().messages.stream({ messages: [] })
    let caught: unknown
    try { await drain(stream) } catch (e) { caught = e }
    expect(caught).toBeInstanceOf(InsufficientCreditsError)
    expect((caught as InsufficientCreditsError).balance).toBe(7)
  })

  it('throws AuthRequiredError on a 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => new Response('{"statusCode":401}', { status: 401 })))
    const stream = createPlatformAnthropic().messages.stream({ messages: [] })
    await expect(drain(stream)).rejects.toBeInstanceOf(AuthRequiredError)
  })

  // A provider outage (operator key out of funds / rejected / Anthropic down) arrives
  // as a 503. It must NOT reach the user as the provider's "your credit balance is too
  // low" — that's the operator's account, and the user was charged nothing.
  it('throws AiUnavailableError on a 503, with no provider billing wording', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => new Response(
      JSON.stringify({ statusCode: 503, statusMessage: 'ai_provider_unavailable' }),
      { status: 503 }
    )))
    const stream = createPlatformAnthropic().messages.stream({ messages: [] })
    let caught: unknown
    try { await drain(stream) } catch (e) { caught = e }
    expect(caught).toBeInstanceOf(AiUnavailableError)
    expect((caught as AiUnavailableError).rateLimited).toBe(false)
    expect((caught as Error).message).not.toMatch(/credit balance/i)
  })

  it('flags a 429 as rate-limited', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => new Response(
      JSON.stringify({ statusCode: 429, statusMessage: 'ai_provider_rate_limited' }),
      { status: 429 }
    )))
    const stream = createPlatformAnthropic().messages.stream({ messages: [] })
    let caught: unknown
    try { await drain(stream) } catch (e) { caught = e }
    expect((caught as AiUnavailableError).rateLimited).toBe(true)
  })

  // Nitro's error envelope (url, statusCode, stack, …) used to land in the chat verbatim
  // as "Something went wrong: {…}". Keep the message; drop the envelope.
  it('surfaces the server error MESSAGE on a non-ok response, not the raw envelope', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => new Response(
      JSON.stringify({
        url: 'http://localhost:3000/api/copilot/stream',
        statusCode: 400,
        statusMessage: 'Server Error',
        message: 'boom',
        stack: ['at APIError.generate (…)']
      }),
      { status: 400 }
    )))
    const stream = createPlatformAnthropic().messages.stream({ messages: [] })
    await expect(drain(stream)).rejects.toThrow(/^boom$/)
  })

  it('reassembles frames split across chunk boundaries', async () => {
    const payload = ndjson([
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'A' } },
      { type: '__final', message: { content: [], stop_reason: 'end_turn', usage: {} } }
    ])
    const mid = Math.floor(payload.length / 2)
    const body = new ReadableStream({
      start(controller) {
        const enc = new TextEncoder()
        controller.enqueue(enc.encode(payload.slice(0, mid)))
        controller.enqueue(enc.encode(payload.slice(mid)))
        controller.close()
      }
    })
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => new Response(body, { status: 200 })))

    const stream = createPlatformAnthropic().messages.stream({ messages: [] })
    const got = await drain(stream) as { delta: { text: string } }[]
    expect(got).toHaveLength(1)
    expect(got[0]!.delta.text).toBe('A')
    expect(((await stream.finalMessage()) as { stop_reason: string }).stop_reason).toBe('end_turn')
  })

  // ─────────────── how the stream ENDED (the silent-failure class) ───────────────
  //
  // The route answers 200 the instant it opens its stream, so every failure after
  // that point arrives as a 200 whose body is short — not as a status. This adapter
  // used to resolve exactly that case as `{ content: [], stop_reason: 'end_turn' }`,
  // so an upstream outage reached the Copilot as a successful EMPTY answer: a blank
  // block, no error, no Retry, and the panel apparently just broken.

  it('re-types an in-band __error frame, so a post-header outage is not a blank answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => new Response(
      ndjson([{ type: '__error', status: 503, code: 'ai_provider_unavailable' }]),
      { status: 200 }
    )))
    const stream = createPlatformAnthropic().messages.stream({ messages: [] })
    let caught: unknown
    try { await drain(stream) } catch (e) { caught = e }
    expect(caught).toBeInstanceOf(AiUnavailableError)
    expect((caught as Error).message).not.toMatch(/credit balance/i)
  })

  it('re-types an in-band rate limit the same way a 429 response is typed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => new Response(
      ndjson([{ type: '__error', status: 429, code: 'ai_provider_rate_limited' }]),
      { status: 200 }
    )))
    const stream = createPlatformAnthropic().messages.stream({ messages: [] })
    let caught: unknown
    try { await drain(stream) } catch (e) { caught = e }
    expect((caught as AiUnavailableError).rateLimited).toBe(true)
  })

  it('throws when the stream ends without __final — a truncated turn is not an empty one', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => new Response(
      ndjson([{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'half' } }]),
      { status: 200 }
    )))
    const stream = createPlatformAnthropic().messages.stream({ messages: [] })
    await expect(drain(stream)).rejects.toBeInstanceOf(AiStreamInterruptedError)
  })

  it('throws on a completely empty 200 body — the exact shape of the silent break', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => new Response('', { status: 200 })))
    const stream = createPlatformAnthropic().messages.stream({ messages: [] })
    await expect(drain(stream)).rejects.toBeInstanceOf(AiStreamInterruptedError)
  })

  it('refuses to invent a final message when finalMessage() is asked without draining', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => new Response('', { status: 200 })))
    const stream = createPlatformAnthropic().messages.stream({ messages: [] })
    await expect(stream.finalMessage()).rejects.toBeInstanceOf(AiStreamInterruptedError)
  })
})
