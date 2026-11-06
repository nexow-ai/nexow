// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  TURN_EVENT_CAPS,
  actionsFromEvents,
  boundToolInput,
  capTurnEvents,
  createTurnRecorder,
  settledSeed,
  sumTurnUsage,
  toolMetaFromResult,
  type WidgetTurnEvent
} from '~/codegen/turnEvents'

const usage = (outputTokens: number) => ({ inputTokens: 10, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 })

describe('createTurnRecorder — block state machine', () => {
  it('opens text lazily, closes it on the boundary, never opens an empty block on \\f', () => {
    const r = createTurnRecorder()
    r.textBoundary() // eager boundary before round 2 of a tools-only round
    expect(r.events()).toEqual([])
    r.text('I will ')
    r.text('probe first.')
    r.textBoundary()
    r.textBoundary()
    r.text('Done.')
    const ev = r.events()
    expect(ev.map((e) => e.type)).toEqual(['text', 'text'])
    expect(ev[0]).toMatchObject({ text: 'I will probe first.', done: true })
    expect(ev[1]).toMatchObject({ text: 'Done.', done: false })
    expect(r.lastText()).toBe('Done.')
  })

  it('thinking → text → tool close each other in order; the round separator opens nothing', () => {
    const r = createTurnRecorder()
    r.thinking('Need the shape')
    r.text('Checking the API.')
    r.toolStart({ id: 'tu1', name: 'probe_url', input: { url: 'https://api.example.com/v1?x=1' } })
    r.thinking('\n\n') // the loop's separator before round 2's reasoning
    r.thinking('Looks fine')
    r.text('Built it.')
    const types = r.events().map((e) => e.type)
    expect(types).toEqual(['thinking', 'text', 'tool', 'thinking', 'text'])
    expect(r.events()[0]).toMatchObject({ type: 'thinking', done: true })
    expect(r.events()[1]).toMatchObject({ type: 'text', done: true })
    expect(r.events()[3]).toMatchObject({ type: 'thinking', text: 'Looks fine', done: true })
  })

  it('times each reasoning block from its first delta to its latest, not to when the next tool starts', () => {
    let t = 1_000
    const r = createTurnRecorder({ now: () => t })
    r.thinking('Need the shape')
    t = 4_000
    r.thinking(' of the response.')
    t = 7_000
    r.thinking(' Probe it.')
    // The write's input streams for 40 s before its tool row opens and closes the block.
    t = 47_000
    r.toolStart({ id: 'tu1', name: 'write_file', input: { path: 'index.js' } })
    t = 50_000
    r.thinking('Second round')
    t = 52_500
    r.thinking('.')
    r.text('Built it.')
    const blocks = r.events().filter((e) => e.type === 'thinking')
    expect(blocks.map((b) => b.ms)).toEqual([6_000, 2_500])
    expect(blocks.every((b) => b.done)).toBe(true)
  })

  it('opens a write row when its file starts streaming, and the tool start adopts it', () => {
    const r = createTurnRecorder()
    r.text('Writing the data layer.')
    r.writeStream('lib/api.js')
    r.writeStream('lib/api.js') // every delta reports the stream; one row
    r.writeStream('index.js') // a second file in the same message
    expect(r.events().map((e) => (e.type === 'tool' ? `${e.name}:${(e.input as { path?: string }).path}:${e.status}` : e.type)))
      .toEqual(['text', 'write_file:lib/api.js:running', 'write_file:index.js:running'])
    expect(r.events()[0]).toMatchObject({ type: 'text', done: true })
    // The calls are reported once their input is complete: they take over those rows.
    r.toolStart({ id: 'tu1', name: 'write_file', input: { path: 'lib/api.js', content: 'export {}' } })
    r.toolStart({ id: 'tu2', name: 'write_file', input: { path: 'index.js', content: 'x' } })
    r.toolEnd({ id: 'tu1', name: 'write_file', input: { path: 'lib/api.js' }, result: 'Wrote lib/api.js (1 lines)' })
    r.toolEnd({ id: 'tu2', name: 'write_file', input: { path: 'index.js' }, result: 'Wrote index.js (1 lines)' })
    const tools = r.events().filter((e) => e.type === 'tool')
    expect(tools).toHaveLength(2)
    expect(tools.map((e) => e.status)).toEqual(['done', 'done'])
    // The adopted row keeps the call's bounded input (a write's content lives in the version).
    expect((tools[0] as { input?: unknown }).input).toEqual({ path: 'lib/api.js' })
  })

  it('a file written again later gets a row of its own; a single-file write streams without a path', () => {
    const r = createTurnRecorder()
    r.writeStream('index.js')
    r.toolStart({ id: 'a', name: 'write_file', input: { path: 'index.js' } })
    r.toolEnd({ id: 'a', name: 'write_file', input: { path: 'index.js' }, result: 'ok' })
    r.writeStream('index.js')
    r.toolStart({ id: 'b', name: 'write_file', input: { path: 'index.js' } })
    r.toolEnd({ id: 'b', name: 'write_file', input: { path: 'index.js' }, result: 'ok' })
    r.writeStream('')
    r.toolStart({ id: 'c', name: 'write_widget', input: { code: 'export function render(){}' } })
    const tools = r.events().filter((e) => e.type === 'tool')
    expect(tools.map((e) => (e.type === 'tool' ? `${e.name}:${e.status}` : ''))).toEqual(['write_file:done', 'write_file:done', 'write_widget:running'])
  })

  it('a stream whose call never arrives (Stop mid-file) does not stay running', () => {
    const r = createTurnRecorder()
    r.writeStream('index.js')
    const settled = r.settle({ stopped: true })
    expect(settled.find((e) => e.type === 'tool')?.status).not.toBe('running')
  })

  it('a lane tool (verifier) running beside the prose does not split the text block', () => {
    const r = createTurnRecorder()
    r.text('Here is ')
    r.toolStart({ name: 'probe_url', input: { url: 'https://h.example/a' }, agent: 'verifier' })
    r.text('the summary.')
    r.toolEnd({ name: 'probe_url', input: { url: 'https://h.example/a' }, agent: 'verifier', result: 'HTTP 200 (JSON)\n{}' })
    const texts = r.events().filter((e) => e.type === 'text')
    expect(texts).toHaveLength(1)
    expect(texts[0]).toMatchObject({ text: 'Here is the summary.' })
    const tool = r.events().find((e) => e.type === 'tool')
    expect(tool).toMatchObject({ status: 'done', agent: 'verifier', meta: { status: 200, json: true } })
  })
})

describe('createTurnRecorder — tool rows', () => {
  it('pairs end with start by tool_use id and records ok/result/meta/ms', () => {
    let t = 1000
    const r = createTurnRecorder({ now: () => t })
    r.toolStart({ id: 'a', name: 'read_file', input: { path: 'index.js' } })
    r.toolStart({ id: 'b', name: 'read_file', input: { path: 'lib/x.js' } })
    t = 1250
    r.toolEnd({ id: 'b', name: 'read_file', input: { path: 'lib/x.js' }, ok: true, result: 'lib/x.js (12 lines)\n1 | x' })
    const [a, b] = r.events()
    expect(a).toMatchObject({ status: 'running' })
    expect(b).toMatchObject({ status: 'done', meta: { lines: 12 }, ms: 250 })
    t = 1300
    r.toolEnd({ id: 'a', name: 'read_file', input: { path: 'index.js' }, ok: false, result: 'No file at "index.js".' })
    expect(a).toMatchObject({ status: 'error', ms: 300, result: 'No file at "index.js".' })
  })

  it('without ids, pairs the oldest running row of the same tool + label + lane (old servers)', () => {
    const r = createTurnRecorder()
    r.toolStart({ name: 'probe_url', input: { path: 'https://a.example/x' } })
    r.toolStart({ name: 'probe_url', input: { path: 'https://a.example/x' } })
    r.toolEnd({ name: 'probe_url', input: { path: 'https://a.example/x' } })
    const rows = r.events()
    expect(rows[0]).toMatchObject({ status: 'done' })
    expect(rows[1]).toMatchObject({ status: 'running' })
  })

  it('an end without a start still makes a row', () => {
    const r = createTurnRecorder()
    r.toolEnd({ id: 'z', name: 'list_files', input: {}, ok: true, result: '3 files · 1.2 KB\n…' })
    expect(r.events()).toHaveLength(1)
    expect(r.events()[0]).toMatchObject({ type: 'tool', name: 'list_files', status: 'done', meta: { lines: 3 } })
  })

  it('web searches are tool rows keyed by id with their results in meta', () => {
    const r = createTurnRecorder()
    r.searchStart({ id: 's1', query: 'tide api' })
    r.searchEnd({ id: 's1', results: [{ title: 'T', url: 'https://t' }] })
    expect(r.events()[0]).toMatchObject({ type: 'tool', name: 'web_search', input: { query: 'tide api' }, status: 'done', meta: { results: [{ title: 'T', url: 'https://t' }] } })
  })

  it('bounds tool inputs: edit snippets are capped, write_file content is dropped', () => {
    const big = 'x'.repeat(5000)
    expect(boundToolInput('edit_file', { path: 'a.js', old_string: big, new_string: 'y', replace_all: true })).toEqual({
      path: 'a.js',
      old_string: `${'x'.repeat(TURN_EVENT_CAPS.toolInputString)}…`,
      new_string: 'y',
      replace_all: true
    })
    expect(boundToolInput('write_file', { path: 'a.js', content: big })).toEqual({ path: 'a.js' })
    expect(boundToolInput('write_widget', { code: big })).toEqual({ path: 'index.js' })
    expect(boundToolInput('run_agent', { role: 'research', task: big }).task).toHaveLength(501)
  })
})

describe('createTurnRecorder — agents, todos, usage, settle', () => {
  it('upserts an agent lane by id and nests nothing itself', () => {
    let t = 0
    const r = createTurnRecorder({ now: () => t })
    r.agent({ id: 'verifier', state: 'working', count: 2 })
    r.toolStart({ name: 'probe_url', input: { url: 'https://h/1' }, agent: 'verifier' })
    t = 40
    r.agent({ id: 'verifier', state: 'done', issues: 0 })
    const [lane] = r.events()
    expect(lane).toMatchObject({ type: 'agent', role: 'verifier', status: 'done', count: 2, issues: 0, ms: 40 })
    expect(r.events()).toHaveLength(2)
    r.agent({ id: 'tu9', role: 'research', title: 'find tides', state: 'working' })
    r.agent({ id: 'tu9', state: 'done', summary: 'ENDPOINT: …', tokens: 900 })
    expect(r.events()[2]).toMatchObject({ type: 'agent', role: 'research', title: 'find tides', status: 'done', tokens: 900, summary: 'ENDPOINT: …' })
  })

  it('keeps ONE todo row and replaces its items in place', () => {
    const r = createTurnRecorder()
    r.todo([{ text: 'a', status: 'pending' }, { text: 'b', status: 'pending' }])
    r.text('hi')
    r.todo([{ text: 'a', status: 'done' }, { text: 'b', status: 'in_progress' }, { text: '   ', status: 'pending' }])
    const todos = r.events().filter((e) => e.type === 'todo')
    expect(todos).toHaveLength(1)
    expect(todos[0]).toMatchObject({ items: [{ text: 'a', status: 'done' }, { text: 'b', status: 'in_progress' }] })
    expect(r.events()[0]!.type).toBe('todo')
  })

  it('sums usage rows and settles open blocks + running rows', () => {
    const r = createTurnRecorder()
    r.usage(usage(100), { round: 1 })
    r.usage(usage(50), { round: 1, agent: 'tu9' })
    r.thinking('…')
    r.text('partial')
    r.toolStart({ id: 'x', name: 'write_file', input: { path: 'a.js' } })
    r.agent({ id: 'tu9', role: 'research', state: 'working' })
    const settled = r.settle({ stopped: true })
    expect(sumTurnUsage(settled).outputTokens).toBe(150)
    expect(settled.find((e) => e.type === 'thinking')).toMatchObject({ done: true })
    expect(settled.find((e) => e.type === 'text')).toMatchObject({ done: true })
    expect(settled.find((e) => e.type === 'tool')).toMatchObject({ status: 'error' })
    expect(settled.find((e) => e.type === 'agent')).toMatchObject({ status: 'failed' })
    expect(settled[settled.length - 1]!.type).toBe('interrupted')
    // A plain copy: mutating the live array does not touch the settled one.
    r.text('more')
    expect(settled.find((e) => e.type === 'text')).toMatchObject({ text: 'partial' })
  })

  it('mutates the array it is given (reactive painting)', () => {
    const live: WidgetTurnEvent[] = []
    const r = createTurnRecorder({ getEvents: () => live })
    r.text('a')
    r.text('b')
    expect(live).toHaveLength(1)
    expect(live[0]).toMatchObject({ text: 'ab' })
  })
})

describe('actionsFromEvents — the legacy list', () => {
  it('reproduces one chip per read/probe/search and ONE writing chip', () => {
    const r = createTurnRecorder()
    r.toolStart({ id: '1', name: 'get_venue_doc', input: { path: 'open_meteo/forecast.md' } })
    r.toolEnd({ id: '1', name: 'get_venue_doc', input: { path: 'open_meteo/forecast.md' }, result: '# doc' })
    r.toolStart({ id: '2', name: 'probe_url', input: { url: 'https://api.open-meteo.com/v1/forecast?x' } })
    r.toolEnd({ id: '2', name: 'probe_url', input: { url: 'https://api.open-meteo.com/v1/forecast?x' }, result: 'HTTP 200 (JSON)\n{}' })
    r.toolStart({ id: '3', name: 'search_public_apis', input: { query: 'tides' } })
    r.searchStart({ id: 's', query: 'moon' })
    r.searchEnd({ id: 's', results: [{ title: 'M', url: 'https://m' }] })
    r.toolStart({ id: '4', name: 'write_file', input: { path: 'lib/a.js', content: '…' } })
    r.toolEnd({ id: '4', name: 'write_file', input: { path: 'lib/a.js' }, ok: true, result: 'Created lib/a.js (3 lines, 20 B). ' })
    r.toolStart({ id: '5', name: 'edit_file', input: { path: 'index.js', old_string: 'a', new_string: 'b' } })
    r.toolEnd({ id: '5', name: 'edit_file', input: { path: 'index.js' }, ok: true, result: 'Edited index.js: 1 replacement at line 4. The file is now 9 lines.' })
    expect(actionsFromEvents(r.events())).toEqual([
      { kind: 'connector', detail: 'OPEN_METEO', done: true },
      { kind: 'probe', detail: 'api.open-meteo.com', done: true },
      { kind: 'api-search', detail: 'tides', done: false },
      { kind: 'web-search', detail: 'moon', done: true, results: [{ title: 'M', url: 'https://m' }] },
      { kind: 'writing', done: true }
    ])
    expect(r.events().find((e) => e.type === 'tool' && e.name === 'edit_file')).toMatchObject({ meta: { replacements: 1, line: 4, lines: 9 } })
  })

  it('a failed write earns no writing chip', () => {
    const r = createTurnRecorder()
    r.toolStart({ id: '5', name: 'edit_file', input: { path: 'index.js', old_string: 'a', new_string: 'b' } })
    r.toolEnd({ id: '5', name: 'edit_file', input: { path: 'index.js' }, ok: false, result: 'No file at "index.js".' })
    expect(actionsFromEvents(r.events())).toEqual([])
  })
})

describe('toolMetaFromResult', () => {
  it('reads probe status, JSON-ness and body size', () => {
    expect(toolMetaFromResult('probe_url', 'HTTP 404 (non-JSON)\nnot found')).toEqual({ status: 404, json: false, bytes: 9 })
    expect(toolMetaFromResult('probe_url', 'HTTP 204 — empty body. …')).toEqual({ status: 204 })
    expect(toolMetaFromResult('probe_url', 'Probe failed before reaching the API: x')).toBeUndefined()
  })
  it('reads counts from the draft result strings', () => {
    expect(toolMetaFromResult('write_file', 'Wrote a.js (84 lines, 2.1 KB). ')).toEqual({ lines: 84 })
    expect(toolMetaFromResult('edit_file', 'Edited a.js: 3 replacements. The file is now 90 lines.')).toEqual({ replacements: 3, lines: 90 })
    expect(toolMetaFromResult('search_public_apis', 'No keyless API in the directory matches "x".')).toEqual({ lines: 0 })
    expect(toolMetaFromResult('search_public_apis', '4 keyless https APIs match "x":')).toEqual({ lines: 4 })
  })
})

describe('capTurnEvents', () => {
  it('applies per-event caps and keeps every row while shrinking an oversized message', () => {
    const events: WidgetTurnEvent[] = []
    for (let i = 0; i < 60; i++) {
      events.push({ id: `t${i}`, type: 'tool', name: 'read_file', input: { path: `f${i}.js`, note: 'n'.repeat(1500) }, status: 'done', result: 'r'.repeat(600) })
    }
    events.push({ id: 'th', type: 'thinking', text: 'z'.repeat(30_000), done: true })
    events.push({ id: 'ag', type: 'agent', role: 'review', status: 'done', summary: 's'.repeat(3000), title: 'T'.repeat(200) })
    const capped = capTurnEvents(events)
    expect(capped).toHaveLength(events.length)
    expect(JSON.stringify(capped).length).toBeLessThanOrEqual(TURN_EVENT_CAPS.messageJson)
    const agent = capped.find((e) => e.type === 'agent')
    expect(agent && agent.type === 'agent' ? agent.summary!.length : 0).toBe(TURN_EVENT_CAPS.agentSummary + 1)
    expect(agent && agent.type === 'agent' ? agent.title!.length : 0).toBe(TURN_EVENT_CAPS.agentTitle + 1)
    // The source array is untouched.
    expect(events[0]).toMatchObject({ result: 'r'.repeat(600) })
  })

  it('keeps only the last eventsPerMessage rows', () => {
    const events: WidgetTurnEvent[] = Array.from({ length: 450 }, (_, i) => ({ id: `u${i}`, type: 'usage' as const, round: i, usage: usage(1) }))
    expect(capTurnEvents(events)).toHaveLength(TURN_EVENT_CAPS.eventsPerMessage)
  })
})

describe('createTurnRecorder — subagent lanes and slices', () => {
  it("keeps a subagent's prose and reasoning in its OWN lane, never the builder's", () => {
    const r = createTurnRecorder()
    r.text('Splitting the work.')
    r.agent({ id: 'tuA', state: 'working', role: 'build', title: 'chart', files: ['lib/chart.js'] })
    r.agentLog({ id: 'tuA', kind: 'thinking', d: 'Plan the axes.' })
    r.agentLog({ id: 'tuA', kind: 'text', d: 'FILES: lib/chart.js' })
    r.agentLog({ id: 'tuA', kind: 'phase', phase: 'writing' })
    // The builder's own prose block is still open: a lane's rows never split it.
    r.text(' Two agents are on it.')
    const ev = r.events()
    expect(ev[0]).toMatchObject({ type: 'text', text: 'Splitting the work. Two agents are on it.' })
    expect(ev.find((e) => e.type === 'thinking')).toMatchObject({ agent: 'tuA', text: 'Plan the axes.' })
    expect(ev.find((e) => e.type === 'text' && e.agent)).toMatchObject({ agent: 'tuA', text: 'FILES: lib/chart.js' })
    expect(ev.find((e) => e.type === 'agent')).toMatchObject({ role: 'build', files: ['lib/chart.js'], phase: 'writing' })
    // What the reply stores is the BUILDER's last prose, not an agent's report.
    expect(r.lastText()).toBe('Splitting the work. Two agents are on it.')
    // Finishing the lane closes its blocks and drops the live phase.
    r.agent({ id: 'tuA', state: 'done', rounds: 3 })
    const lane = r.events().find((e) => e.type === 'agent')!
    expect(lane).toMatchObject({ status: 'done', rounds: 3 })
    expect(lane).not.toHaveProperty('phase')
    const laneBlocks = r.events().filter((e) => (e.type === 'text' || e.type === 'thinking') && e.agent === 'tuA')
    expect(laneBlocks.every((e) => (e as { done?: boolean }).done)).toBe(true)
  })

  it("opens a lane's write row on 'write' and lets that lane's tool start adopt it", () => {
    const r = createTurnRecorder()
    r.agent({ id: 'tuA', state: 'working', role: 'build' })
    r.agentLog({ id: 'tuA', kind: 'write', path: 'lib/a.js' })
    r.toolStart({ id: 'w1', name: 'write_file', input: { path: 'lib/a.js', content: 'x' }, agent: 'tuA' })
    r.toolEnd({ id: 'w1', name: 'write_file', input: { path: 'lib/a.js' }, ok: true, result: 'Wrote lib/a.js (1 lines, 1 chars).', agent: 'tuA' })
    const writes = r.events().filter((e) => e.type === 'tool')
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ name: 'write_file', agent: 'tuA', status: 'done' })
  })

  it('marks the run_agent call with the lane it spawned', () => {
    const r = createTurnRecorder()
    r.toolStart({ id: 'tuA', name: 'run_agent', input: { role: 'build', task: 't' } })
    expect(r.events()[0]).toMatchObject({ type: 'tool', name: 'run_agent', spawns: 'tuA' })
  })

  it('resumes from a seeded timeline: rows kept and settled, lanes found by id, slice marked', () => {
    const seed: WidgetTurnEvent[] = [
      { id: 'x1', type: 'text', text: 'part one', done: false },
      { id: 'agent:tuA', type: 'agent', role: 'build', status: 'working', phase: 'writing' },
      { id: 'x2', type: 'tool', name: 'write_file', status: 'running', agent: 'tuA' }
    ]
    const r = createTurnRecorder({ seed })
    r.slice(2, 'time')
    r.agent({ id: 'tuA', state: 'done', summary: 'FILES: a.js' })
    const ev = r.events()
    expect(ev[0]).toMatchObject({ type: 'text', done: true })
    expect(ev.filter((e) => e.type === 'agent')).toHaveLength(1) // the seeded lane, not a second one
    expect(ev.find((e) => e.id === 'x2')).toMatchObject({ status: 'error' })
    expect(ev.find((e) => e.type === 'slice')).toMatchObject({ n: 2, reason: 'time' })
    // The seed itself is never mutated (it is the checkpoint's copy).
    expect(seed[0]).toMatchObject({ done: false })
  })

  it('trims a long agent narration when the message is over its size cap — last', () => {
    const big = 'y'.repeat(TURN_EVENT_CAPS.agentTextBlock + 500)
    const out = capTurnEvents([{ id: 'a', type: 'text', text: big, agent: 'tuA' }])
    expect((out[0] as { text: string }).text.length).toBeLessThanOrEqual(TURN_EVENT_CAPS.agentTextBlock + 1)
  })
})

describe('createTurnRecorder — the front door and the board', () => {
  it('keeps the acknowledgement on one row of its own, which is never the reply', () => {
    const r = createTurnRecorder()
    r.ack('On ')
    r.ack('it.')
    r.text('The answer.')
    const rows = r.events().filter((e) => e.type === 'text')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ text: 'On it.', ack: true })
    expect(r.lastText()).toBe('The answer.')
  })

  it('leaves the reply empty when only the acknowledgement was written', () => {
    const r = createTurnRecorder()
    r.ack('On it.')
    expect(r.lastText()).toBe('')
  })

  it('records a plan, and a lane\'s team and real start time', () => {
    const r = createTurnRecorder({ now: () => 50 })
    r.plan({ team: 'plan', title: 'Desk', agents: [{ id: 'plan~1', title: 'A', files: ['a.js'] }] })
    r.agent({ id: 'plan~1', state: 'working', role: 'build', team: 'plan', at: 42 })
    expect(r.events()[0]).toMatchObject({ type: 'plan', team: 'plan', at: 50 })
    expect(r.events()[1]).toMatchObject({ type: 'agent', team: 'plan', startedAt: 42 })
  })

  it('stamps a lane\'s rows with when they began, and the builder\'s with nothing', () => {
    const r = createTurnRecorder({ now: () => 7 })
    r.agent({ id: 'x', state: 'working', role: 'build' })
    r.thinking('hm', 'x')
    r.toolStart({ id: 't', name: 'read_file', input: {}, agent: 'x' })
    r.toolStart({ id: 'b', name: 'read_file', input: {} })
    expect(r.events().find((e) => e.id !== 'agent:x' && e.type === 'thinking')).toMatchObject({ at: 7 })
    const tools = r.events().filter((e) => e.type === 'tool')
    expect(tools[0]).toMatchObject({ at: 7 })
    expect(tools[1]).not.toHaveProperty('at')
  })

  it('shows the line a working lane is on, and forgets it when the lane ends', () => {
    const r = createTurnRecorder()
    r.agent({ id: 'x', state: 'working', role: 'build' })
    r.agentLog({ id: 'x', kind: 'code', path: 'a.js', line: 'const a = 1', lines: 12 })
    expect(r.events()[0]).toMatchObject({ live: { path: 'a.js', line: 'const a = 1', lines: 12 } })
    r.agent({ id: 'x', state: 'done' })
    expect(r.events()[0]).not.toHaveProperty('live')
  })

  it('marks a lane in flight at a hand-over as stopped, because the build carries on', () => {
    const seed = [{ id: 'agent:x', type: 'agent', role: 'build', status: 'working', phase: 'writing', live: { line: 'x' } }] as never
    expect(settledSeed(seed)[0]).toEqual({ id: 'agent:x', type: 'agent', role: 'build', status: 'stopped' })
  })
})

describe('capTurnEvents — a board survives the row cap', () => {
  it('drops the oldest plain rows first, never a plan or an agent', () => {
    const rows = [
      { id: 'plan:p', type: 'plan', team: 'p', title: 't', agents: [], at: 1 },
      { id: 'agent:a', type: 'agent', role: 'build', status: 'done' },
      ...Array.from({ length: TURN_EVENT_CAPS.eventsPerMessage + 5 }, (_, i) => ({ id: `t${i}`, type: 'tool', name: 'read_file', status: 'done' }))
    ] as never[]
    const out = capTurnEvents(rows)
    expect(out).toHaveLength(TURN_EVENT_CAPS.eventsPerMessage)
    expect(out[0]).toMatchObject({ type: 'plan' })
    expect(out[1]).toMatchObject({ type: 'agent' })
    expect(out.at(-1)).toMatchObject({ id: `t${TURN_EVENT_CAPS.eventsPerMessage + 4}` })
  })

  it('never carries a live line into anything stored', () => {
    const out = capTurnEvents([{ id: 'agent:a', type: 'agent', role: 'build', status: 'working', live: { line: 'x' } }] as never[])
    expect(out[0]).not.toHaveProperty('live')
  })
})
