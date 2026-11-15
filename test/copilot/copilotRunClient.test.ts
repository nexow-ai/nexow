// The browser transport for durable runs (app/copilot/copilotRunClient.ts). What
// matters: frames reach the handlers in order, the terminal frame decides the
// outcome, and a stream that ends with NO terminal frame is 'detached' — not an
// error — because the server still owns the turn.

import { describe, it, expect, vi } from 'vitest'
import { startCopilotRun, cancelCopilotRun } from '~/copilot/copilotRunClient'
import { InsufficientCreditsError, AuthRequiredError } from '~/codegen/credits'
import type { CopilotRunRequest } from '~/copilot/copilotRunClient'

const body: CopilotRunRequest = {
  conversationId: 'c1',
  turnId: 't1',
  model: 'claude-sonnet-5',
  reasoningLevel: 'balanced',
  webSearch: false,
  scope: { connectors: true, widgets: true, trading: false },
  history: [{ role: 'user', content: 'hi' }],
  userText: 'hi',
  userMessage: { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }
}

function ndjson(lines: unknown[], status = 200): Response {
  const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n'
  return new Response(text, { status, headers: { 'content-type': 'application/x-ndjson' } })
}

describe('startCopilotRun', () => {
  it('hands every frame to the handlers and resolves done on __done', async () => {
    const fetchImpl = vi.fn(async () => ndjson([
      { type: 'run', id: 'r1' },
      { type: 'event', ev: { kind: 'text-start', blockKey: 'b' } },
      { type: 'usage', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, first: true },
      { type: '__done', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, durationMs: 3 }
    ])) as unknown as typeof fetch
    const frames: string[] = []
    let runId = ''
    const end = await startCopilotRun(body, { onRun: (id) => { runId = id }, onFrame: (f) => frames.push(f.type) }, { fetchImpl })
    expect(runId).toBe('r1')
    expect(frames).toEqual(['event', 'usage'])
    expect(end).toMatchObject({ kind: 'done', usage: { durationMs: 3 } })
    const call = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!
    expect(call[0]).toBe('/api/copilot/run')
    expect(JSON.parse(String(call[1].body))).toMatchObject({ conversationId: 'c1', turnId: 't1' })
  })

  it('reports a stream that ended without a terminal frame as detached', async () => {
    const fetchImpl = (async () => ndjson([{ type: 'run', id: 'r1' }, { type: 'event', ev: { kind: 'text-start', blockKey: 'b' } }])) as unknown as typeof fetch
    const end = await startCopilotRun(body, { onFrame: () => {} }, { fetchImpl })
    expect(end).toEqual({ kind: 'detached' })
  })

  it('surfaces the server\'s in-band failure as an error outcome', async () => {
    const fetchImpl = (async () => ndjson([{ type: 'run', id: 'r1' }, { type: '__error', code: 'timeout' }])) as unknown as typeof fetch
    const end = await startCopilotRun(body, { onFrame: () => {} }, { fetchImpl })
    expect(end).toMatchObject({ kind: 'error', frame: { code: 'timeout' } })
  })

  it('types a 402 and a 401 before any stream opens', async () => {
    const paywall = (async () => new Response(JSON.stringify({ data: { balance: 3 } }), { status: 402 })) as unknown as typeof fetch
    await expect(startCopilotRun(body, { onFrame: () => {} }, { fetchImpl: paywall })).rejects.toBeInstanceOf(InsufficientCreditsError)
    const wall = (async () => new Response('', { status: 401 })) as unknown as typeof fetch
    await expect(startCopilotRun(body, { onFrame: () => {} }, { fetchImpl: wall })).rejects.toBeInstanceOf(AuthRequiredError)
  })

  it('treats a 409 as "already ran" so the client adopts the doc', async () => {
    const fetchImpl = (async () => new Response('', { status: 409 })) as unknown as typeof fetch
    await expect(startCopilotRun(body, { onFrame: () => {} }, { fetchImpl })).resolves.toEqual({ kind: 'already-ran' })
  })
})

describe('acknowledged cancellation', () => {
  it('surfaces refusal when the UI must distinguish local abort from remote cancellation', async () => {
    const bad=(async()=>new Response('',{status:503})) as typeof fetch
    await expect(cancelCopilotRun('run-1',bad,true)).rejects.toThrow('not acknowledged')
    const good=(async()=>new Response('{}',{status:200})) as typeof fetch
    await expect(cancelCopilotRun('run-1',good,true)).resolves.toBeUndefined()
  })
})
