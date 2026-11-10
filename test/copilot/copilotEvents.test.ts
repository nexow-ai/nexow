// The shared LoopEvent → CopilotEvent recorder (app/copilot/copilotEvents.ts). It
// paints the browser's live timeline AND builds the server run's checkpoint, so the
// two must agree — and a resumed run must start from a timeline with no dead steps.

import { describe, it, expect } from 'vitest'
import { compactCrewEvents, createCopilotEventRecorder, eventsForResume, settleOpenSteps } from '~/copilot/copilotEvents'
import type { CopilotCrew, CopilotEvent } from '~/copilot/copilotTypes'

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

// ── Crews ────────────────────────────────────────────────────────────────

function crewOf(lanes: Partial<CopilotCrew['lanes'][number]>[]): CopilotCrew {
  return {
    startedAt: 1,
    lanes: lanes.map((l, i) => ({ id: `tu~${i}`, index: i, title: `L${i}`, task: 't', status: 'working', rounds: 0, toolCount: 0, events: [], ...l }))
  }
}

describe('crew recording', () => {
  it('starts a crew on its run_agents step and records each lane into its own timeline', () => {
    const events = record((r) => {
      r.onEvent({ kind: 'tool-run', toolUseId: 'tu', name: 'run_agents', input: {} })
      r.onCrew('tu', { op: 'start', crew: crewOf([{}, {}]) })
      r.onCrew('tu', { op: 'event', lane: 'tu~1', ev: { kind: 'text-start', blockKey: '0:0' } })
      r.onCrew('tu', { op: 'event', lane: 'tu~1', ev: { kind: 'text-delta', blockKey: '0:0', delta: 'Looking at\nfunding rates' } })
      r.onCrew('tu', { op: 'meta', lane: 'tu~1', meta: { status: 'done', report: 'RESULT: ok' } })
      r.onCrew('tu', { op: 'end', endedAt: 9 })
    })
    const step = events[0]!
    expect(step.type === 'tool' && step.crew?.endedAt).toBe(9)
    const lanes = step.type === 'tool' ? step.crew!.lanes : []
    expect(lanes[0]!.events).toEqual([])
    expect(lanes[1]!.events).toMatchObject([{ type: 'text', text: 'Looking at\nfunding rates' }])
    expect(lanes[1]!.live).toBe('funding rates')
    expect(lanes[1]!.status).toBe('done')
  })

  it('queues crew operations that arrive before their step', () => {
    const events = record((r) => {
      r.onCrew('tu', { op: 'start', crew: crewOf([{}]) })
      r.onEvent({ kind: 'tool-run', toolUseId: 'tu', name: 'run_agents', input: {} })
    })
    expect(events[0]!.type === 'tool' && events[0]!.crew?.lanes).toHaveLength(1)
  })

  it('settling a turn stops lanes that never finished and closes their steps', () => {
    const crew = crewOf([
      { status: 'done', endedAt: 5 },
      { status: 'working', events: [{ id: 's', type: 'tool', useId: 'x', name: 'create_widget', kind: 'build', title: 'widget.create', status: 'running', startedAt: 0 }] }
    ])
    const [step] = settleOpenSteps([{ id: 'c', type: 'tool', useId: 'tu', name: 'run_agents', kind: 'crew', title: 'crew.run', status: 'running', startedAt: 0, crew }])
    expect(step!.type === 'tool' && step!.status).toBe('error')
    const lanes = step!.type === 'tool' ? step!.crew!.lanes : []
    expect(lanes.map((l) => l.status)).toEqual(['done', 'stopped'])
    expect(lanes[1]!.events[0]!.type === 'tool' && lanes[1]!.events[0]!.status).toBe('error')
  })

  it('a resume keeps the pending crew step it re-executes', () => {
    const crew = crewOf([{ status: 'working', events: [{ id: 'd', type: 'text', text: 'half', done: false }] }])
    const events: CopilotEvent[] = [
      { id: 'c', type: 'tool', useId: 'tu', name: 'run_agents', kind: 'crew', title: 'crew.run', status: 'running', startedAt: 0, crew },
      { id: 'o', type: 'tool', useId: 'other', name: 'list_widgets', kind: 'widget', title: 'widgets.list', status: 'running', startedAt: 0 }
    ]
    expect(eventsForResume(events)).toEqual([])
    const kept = eventsForResume(events, new Set(['tu']))
    expect(kept.map((e) => e.id)).toEqual(['c'])
    expect(kept[0]!.type === 'tool' && kept[0]!.crew!.lanes[0]!.events).toEqual([])
  })

  it('stores lanes with reasoning and tool payloads cut, and leaves crew-less turns alone', () => {
    const plain: CopilotEvent[] = [{ id: 't', type: 'text', text: 'hi' }]
    expect(compactCrewEvents(plain)).toBe(plain)
    const crew = crewOf([{
      events: [
        { id: 'th', type: 'thinking', text: 'y'.repeat(2000), done: true },
        { id: 'tl', type: 'tool', useId: 'q', name: 'query_database', kind: 'db', title: 'db.query', status: 'done', startedAt: 0, resultText: 'r'.repeat(5000), meta: { rows: [1, 2, 3] } }
      ]
    }])
    const out = compactCrewEvents([{ id: 'c', type: 'tool', useId: 'tu', name: 'run_agents', kind: 'crew', title: 'crew.run', status: 'done', startedAt: 0, crew }])
    const lane = out[0]!.type === 'tool' ? out[0]!.crew!.lanes[0]! : null
    const [thinking, tool] = lane!.events
    expect(thinking!.type === 'thinking' && thinking!.text.length).toBeLessThan(500)
    expect(tool!.type === 'tool' && tool!.resultText!.length).toBeLessThan(700)
    expect(tool!.type === 'tool' && tool!.meta).toBeUndefined()
    // The live crew is not mutated.
    expect(crew.lanes[0]!.events[1]!.type === 'tool' && (crew.lanes[0]!.events[1] as { meta?: unknown }).meta).toEqual({ rows: [1, 2, 3] })
  })
})
