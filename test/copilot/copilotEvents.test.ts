// The shared LoopEvent → CopilotEvent recorder (app/copilot/copilotEvents.ts). It
// paints the browser's live timeline AND builds the server run's checkpoint, so the
// two must agree — and a resumed run must start from a timeline with no dead steps.

import { describe, it, expect } from 'vitest'
import { createCopilotEventRecorder, eventsForResume, settleOpenSteps } from '~/copilot/copilotEvents'
import type { CopilotEvent } from '~/copilot/copilotTypes'

function record(play: (r: ReturnType<typeof createCopilotEventRecorder>) => void, seed: CopilotEvent[] = []): CopilotEvent[] {
  const events = seed
  const r = createCopilotEventRecorder(() => events)
  play(r)
  return events
}

describe('createCopilotEventRecorder', () => {
  it('accumulates thinking and text deltas into one step each', () => {
    const events = record((r) => {
      r.onEvent({ kind: 'thinking-start', blockKey: '0:0' })
      r.onEvent({ kind: 'thinking-delta', blockKey: '0:0', delta: 'let me ' })
      r.onEvent({ kind: 'thinking-delta', blockKey: '0:0', delta: 'think' })
      r.onEvent({ kind: 'thinking-stop', blockKey: '0:0' })
      r.onEvent({ kind: 'text-start', blockKey: '0:1' })
      r.onEvent({ kind: 'text-delta', blockKey: '0:1', delta: 'hi' })
      r.onEvent({ kind: 'text-stop', blockKey: '0:1' })
    })
    expect(events).toMatchObject([
      { type: 'thinking', text: 'let me think', done: true },
      { type: 'text', text: 'hi', done: true }
    ])
  })

  it('tracks a tool call from start to result on one step', () => {
    const events = record((r) => {
      r.onEvent({ kind: 'tool-start', toolUseId: 'tu1', name: 'list_widgets' })
      r.onEvent({ kind: 'tool-run', toolUseId: 'tu1', name: 'list_widgets', input: { a: 1 } })
      r.onEvent({ kind: 'tool-result', toolUseId: 'tu1', name: 'list_widgets', result: { content: 'ok', meta: { n: 2 } } })
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'tool', useId: 'tu1', name: 'list_widgets', input: { a: 1 }, resultText: 'ok', meta: { n: 2 }, status: 'done' })
  })

  it('creates the step for a result whose start was never streamed', () => {
    // A tool_use block that only materialised in the final message (no block_start)
    // still ran and must not vanish from the timeline.
    const events = record((r) => {
      r.onEvent({ kind: 'tool-result', toolUseId: 'tu2', name: 'read_widget', result: { content: 'x', isError: true } })
    })
    expect(events).toMatchObject([{ type: 'tool', useId: 'tu2', status: 'error', resultText: 'x' }])
  })

  it('applies a progress patch that arrives before its step exists', () => {
    const events = record((r) => {
      r.onProgress('tu3', { build: { widgetId: 'w1', mode: 'create' } })
      r.onEvent({ kind: 'tool-run', toolUseId: 'tu3', name: 'create_widget', input: {} })
    })
    expect(events[0]).toMatchObject({ type: 'tool', build: { widgetId: 'w1', mode: 'create' } })
  })

  it('binds to steps already in the array — a resumed checkpoint keeps its ids', () => {
    const seed: CopilotEvent[] = [{ id: 'keep', type: 'tool', useId: 'tu4', name: 'x', kind: 'tool', title: 'x', status: 'running', startedAt: 1 }]
    const events = record((r) => {
      r.onEvent({ kind: 'tool-result', toolUseId: 'tu4', name: 'x', result: { content: 'done' } })
    }, seed)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ id: 'keep', status: 'done', resultText: 'done' })
  })

  it('records a search from its start to its results', () => {
    const events = record((r) => {
      r.onEvent({ kind: 'search-start', toolUseId: 's1', query: 'btc' })
      r.onEvent({ kind: 'search-result', toolUseId: 's1', results: [{ title: 'a', url: 'https://a' }] })
    })
    expect(events).toMatchObject([{ type: 'search', query: 'btc', status: 'done', results: [{ url: 'https://a' }] }])
  })
})

describe('settleOpenSteps', () => {
  it('closes every running step and open block without touching settled ones', () => {
    const out = settleOpenSteps([
      { id: '1', type: 'tool', useId: 'a', name: 'x', kind: 'tool', title: 'x', status: 'running', startedAt: 1 },
      { id: '2', type: 'search', useId: 'b', status: 'done', startedAt: 1 },
      { id: '3', type: 'text', text: 'partial', done: false },
      { id: '4', type: 'thinking', text: 't', done: true }
    ])
    expect(out).toMatchObject([{ status: 'error' }, { status: 'done' }, { done: true }, { done: true }])
  })
})

describe('eventsForResume', () => {
  it('drops the steps of the round that was cut off and keeps everything settled', () => {
    const out = eventsForResume([
      { id: '1', type: 'text', text: 'round one', done: true },
      { id: '2', type: 'tool', useId: 'a', name: 'x', kind: 'tool', title: 'x', status: 'done', startedAt: 1 },
      { id: '3', type: 'tool', useId: 'b', name: 'y', kind: 'tool', title: 'y', status: 'running', startedAt: 1 },
      { id: '4', type: 'text', text: 'half a sen', done: false }
    ])
    expect(out.map((e) => e.id)).toEqual(['1', '2'])
  })
})
