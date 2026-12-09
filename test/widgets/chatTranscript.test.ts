// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { WidgetChatMessage } from '~/widgets/db'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import { compactWork, groupEvents, laneSegments, legacyEvents, resultSummary, timelineFor, toolTitle, workSummary } from '~/widgets/chatTranscript'

const tool = (over: Partial<Extract<WidgetTurnEvent, { type: 'tool' }>>): Extract<WidgetTurnEvent, { type: 'tool' }> => ({
  id: over.id ?? Math.random().toString(36),
  type: 'tool',
  name: 'read_file',
  status: 'done',
  ...over
})

describe('legacyEvents / timelineFor', () => {
  it('maps actions, thinking and content of a pre-timeline message into rows', () => {
    const m: WidgetChatMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'Built it.',
      thinking: 'hmm',
      actions: [
        { kind: 'connector', detail: 'OPEN_METEO', done: true },
        { kind: 'web-search', detail: 'moon', done: true, results: [{ title: 'M', url: 'https://m' }] },
        { kind: 'api-search', detail: 'tides', done: true },
        { kind: 'probe', detail: 'api.example', done: false },
        { kind: 'writing', done: true }
      ]
    }
    const ev = legacyEvents(m)
    expect(ev.map((e) => e.type)).toEqual(['thinking', 'tool', 'tool', 'tool', 'tool', 'tool', 'text'])
    expect(ev[1]).toMatchObject({ name: 'get_venue_doc', input: { path: 'OPEN_METEO' } })
    expect(ev[2]).toMatchObject({ name: 'web_search', meta: { results: [{ title: 'M', url: 'https://m' }] } })
    expect(ev[4]).toMatchObject({ name: 'probe_url', status: 'running' })
    expect(ev[5]).toMatchObject({ name: 'write_file', input: { path: 'index.js' } })
    expect(ev[6]).toMatchObject({ type: 'text', text: 'Built it.', done: true })
  })
  it('prefers live events for a pending message and stored events for a settled one', () => {
    const live: WidgetTurnEvent[] = [{ id: 'l', type: 'text', text: 'streaming', done: false }]
    const stored: WidgetTurnEvent[] = [{ id: 's', type: 'text', text: 'stored', done: true }]
    expect(timelineFor({ id: 'a', role: 'assistant', content: '', pending: true }, live)).toBe(live)
    expect(timelineFor({ id: 'a', role: 'assistant', content: 'x', events: stored })).toBe(stored)
    expect(timelineFor({ id: 'a', role: 'assistant', content: 'x' })[0]).toMatchObject({ type: 'text', text: 'x' })
    expect(timelineFor({ id: 'a', role: 'assistant', content: '' })).toEqual([])
  })

  it('drops the closing Options line from the prose once it renders as quick replies', () => {
    const stored: WidgetTurnEvent[] = [
      { id: 't1', type: 'text', text: 'Checking CoinGecko.', done: true },
      { id: 'p', type: 'tool', name: 'probe_url', status: 'done' },
      { id: 't2', type: 'text', text: 'Plan: poll every 30 s.\n\nOptions: Build it · Adjust', done: true }
    ]
    const settled = timelineFor({ id: 'a', role: 'assistant', content: 'Plan: poll every 30 s.', options: ['Build it', 'Adjust'], events: stored })
    expect(settled.map((e) => (e.type === 'text' ? e.text : e.type))).toEqual(['Checking CoinGecko.', 'tool', 'Plan: poll every 30 s.'])
    // The stored timeline is left as it was.
    expect((stored[2] as { text: string }).text).toContain('Options:')
    // A reply that was nothing but the options line leaves no empty prose row.
    const bare = timelineFor({ id: 'b', role: 'assistant', content: '', options: ['BTC', 'ETH'], events: [{ id: 'x', type: 'text', text: 'Options: BTC · ETH', done: true }] })
    expect(bare).toEqual([])
  })
})

describe('groupEvents', () => {
  it('nests agent-tagged tools under their card, drops usage rows, keeps orphans flat', () => {
    const events: WidgetTurnEvent[] = [
      { id: 't0', type: 'text', text: 'Checking.', done: true },
      { id: 'agent:tu9', type: 'agent', role: 'research', status: 'done' },
      tool({ id: 'c1', name: 'probe_url', agent: 'tu9' }),
      tool({ id: 'c2', name: 'read_file', agent: 'tu9' }),
      { id: 'u', type: 'usage', round: 1, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } },
      tool({ id: 'orphan', name: 'probe_url', agent: 'ghost' }),
      tool({ id: 'main', name: 'write_file' }),
      { id: 'agent:verifier', type: 'agent', role: 'verifier', status: 'done' },
      tool({ id: 'v1', name: 'probe_url', agent: 'verifier' })
    ]
    const items = groupEvents(events)
    expect(items.map((i) => (i.kind === 'task' ? `task:${i.agent.role}:${i.tools.length}` : i.kind === 'team' ? i.id : i.event.id))).toEqual([
      't0', 'task:research:2', 'orphan', 'main', 'task:verifier:1'
    ])
  })
})

describe('toolTitle / resultSummary', () => {
  it('prints name(arg) with hosts for probes and role titles for agents', () => {
    expect(toolTitle(tool({ name: 'probe_url', input: { url: 'https://www.api.example.com/v1/x?y=1' } }))).toEqual({ name: 'probe_url', arg: 'api.example.com/v1/x' })
    expect(toolTitle(tool({ name: 'move_file', input: { from: 'a.js', to: 'lib/a.js' } }))).toEqual({ name: 'move_file', arg: 'a.js → lib/a.js' })
    expect(toolTitle(tool({ name: 'run_agent', input: { role: 'research', task: 'find tides' } }))).toEqual({ name: 'Research', arg: 'find tides' })
    expect(toolTitle(tool({ name: 'read_file', input: { path: 'x'.repeat(100) } })).arg).toHaveLength(64)
  })
  it('summarises by meta first, then the first result line', () => {
    expect(resultSummary(tool({ status: 'running' }))).toBeNull()
    expect(resultSummary(tool({ name: 'probe_url', meta: { status: 404, json: false, bytes: 2048 } }))).toEqual({ text: '404 · text · 2.0 KB', tone: 'error' })
    expect(resultSummary(tool({ name: 'edit_file', meta: { added: 4, removed: 1 } }))).toEqual({ text: '+4 −1', tone: 'muted' })
    expect(resultSummary(tool({ name: 'write_file', meta: { lines: 84 } }))).toEqual({ text: '84 lines', tone: 'muted' })
    expect(resultSummary(tool({ name: 'web_search', meta: { results: [] } }))).toEqual({ text: '0 results', tone: 'muted' })
    expect(resultSummary(tool({ name: 'write_file', meta: { lines: 1 } }))).toEqual({ text: '1 line', tone: 'muted' })
    expect(resultSummary(tool({ name: 'list_files', meta: { lines: 1 } }))).toEqual({ text: '1 file', tone: 'muted' })
    expect(resultSummary(tool({ name: 'delete_file', result: 'Deleted a.js. 3 files left.' }))).toEqual({ text: 'Deleted a.js. 3 files left.', tone: 'muted' })
    expect(resultSummary(tool({ status: 'error' }))).toEqual({ text: 'error', tone: 'error' })
  })
})

describe('groupEvents — agents', () => {
  it("nests a lane's prose and reasoning in its card, folds its run_agent call, and boards parallel agents as a team", () => {
    const events: WidgetTurnEvent[] = [
      { id: 'p', type: 'text', text: 'Splitting.', done: true },
      tool({ id: 'r1', name: 'run_agent', spawns: 'tuA', input: { role: 'build', task: 'a' } }),
      { id: 'agent:tuA', type: 'agent', role: 'build', status: 'working', files: ['lib/a.js'] },
      tool({ id: 'r2', name: 'run_agent', spawns: 'tuB', input: { role: 'build', task: 'b' } }),
      { id: 'agent:tuB', type: 'agent', role: 'build', status: 'done' },
      { id: 'th', type: 'thinking', text: 'axes', agent: 'tuA', done: true },
      tool({ id: 'w', name: 'write_file', agent: 'tuA', input: { path: 'lib/a.js' } }),
      { id: 'rep', type: 'text', text: 'FILES: lib/a.js', agent: 'tuA', done: true },
      { id: 'fin', type: 'text', text: 'Wired.', done: true }
    ]
    const items = groupEvents(events)
    expect(items.map((i) => i.kind)).toEqual(['event', 'team', 'event'])
    const team = items[1] as Extract<(typeof items)[number], { kind: 'team' }>
    expect(team.tasks.map((t) => t.agent.id)).toEqual(['agent:tuA', 'agent:tuB'])
    expect(team.tasks[0]!.rows.map((r) => r.id)).toEqual(['th', 'w', 'rep'])
    expect(team.tasks[0]!.tools.map((r) => r.id)).toEqual(['w'])
  })

  it('leaves a lone agent as a card, and an old run_agent row without `spawns` in place', () => {
    const events: WidgetTurnEvent[] = [
      tool({ id: 'old', name: 'run_agent', input: { role: 'research', task: 'x' } }),
      { id: 'agent:tu9', type: 'agent', role: 'research', status: 'done' }
    ]
    expect(groupEvents(events).map((i) => i.kind)).toEqual(['event', 'task'])
  })
})

describe('groupEvents — run_agents', () => {
  it("folds a team call into the board its lanes (<id>~n) form, and titles an unfolded one", () => {
    const events: WidgetTurnEvent[] = [
      tool({ id: 'call', name: 'run_agents', spawns: 'tm', input: { count: 2 } }),
      { id: 'agent:tm~1', type: 'agent', role: 'build', status: 'done' },
      { id: 'agent:tm~2', type: 'agent', role: 'build', status: 'working' }
    ]
    expect(groupEvents(events).map((i) => i.kind)).toEqual(['team'])
    expect(toolTitle(tool({ name: 'run_agents', input: { count: 3 } }))).toEqual({ name: 'Team', arg: '3 agents' })
  })
})

describe('groupEvents — teams by name', () => {
  const agent = (id: string, team?: string, extra = {}) => ({ id: `agent:${id}`, type: 'agent' as const, role: 'build' as const, status: 'working' as const, ...(team ? { team } : {}), ...extra })
  const plan = { id: 'plan:plan', type: 'plan' as const, team: 'plan', title: 'Desk', agents: [{ id: 'plan~1', title: 'A', files: ['a.js'] }], at: 1 }

  it('stands a planned board up before any agent has started', () => {
    const items = groupEvents([plan])
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'team', id: 'team:plan', tasks: [], plan: { title: 'Desk' } })
  })

  it('gathers a team\'s agents wherever their rows fall, not only side by side', () => {
    const items = groupEvents([
      agent('x', 't'),
      { id: 'n', type: 'text', text: 'note', done: true },
      agent('y', 't')
    ])
    const team = items.find((i) => i.kind === 'team')
    expect(team && team.kind === 'team' ? team.tasks.map((t) => t.agent.id) : []).toEqual(['agent:x', 'agent:y'])
  })

  it('leaves a lone named agent as a card, not a team of one', () => {
    const items = groupEvents([agent('x', 'round-1')])
    expect(items.map((i) => i.kind)).toEqual(['task'])
  })

  it('keeps two teams apart', () => {
    const items = groupEvents([agent('a', 't1'), agent('b', 't1'), agent('c', 't2'), agent('d', 't2')])
    expect(items.map((i) => i.kind)).toEqual(['team', 'team'])
  })

  it('never puts the verifier on a board', () => {
    const items = groupEvents([agent('a', 't'), agent('b', 't'), { id: 'agent:verifier', type: 'agent' as const, role: 'verifier' as const, status: 'done' as const, team: 't' }])
    expect(items.map((i) => i.kind)).toEqual(['team', 'task'])
  })

  it('still gathers adjacent cards of a turn stored before lanes named a team', () => {
    expect(groupEvents([agent('a'), agent('b')]).map((i) => i.kind)).toEqual(['team'])
  })

  it('nests a lane\'s rows under its card on the board', () => {
    const items = groupEvents([
      agent('a', 't'),
      agent('b', 't'),
      { id: 'w', type: 'tool' as const, name: 'write_file', status: 'running' as const, agent: 'a' }
    ])
    expect(items[0]!.kind === 'team' && items[0]!.tasks[0]!.tools.map((x) => x.id)).toEqual(['w'])
  })
})

describe('laneSegments', () => {
  const row = (type: string, at: number, name?: string) => ({ id: `${type}${at}`, type, at, ...(name ? { name } : {}), text: '', status: 'done' }) as never

  it('runs each row until the next begins, and the last until the lane\'s end', () => {
    expect(laneSegments([row('thinking', 0), row('tool', 10, 'write_file'), row('tool', 30, 'read_file')], 40)).toEqual([
      { kind: 'think', from: 0, to: 10 },
      { kind: 'write', from: 10, to: 30 },
      { kind: 'tool', from: 30, to: 40 }
    ])
  })

  it('merges neighbouring rows of one kind', () => {
    expect(laneSegments([row('tool', 0, 'write_file'), row('tool', 5, 'edit_file')], 9)).toEqual([{ kind: 'write', from: 0, to: 9 }])
  })

  it('has nothing to divide for rows stored without a time', () => {
    expect(laneSegments([{ id: 't', type: 'thinking', text: '' }], 9)).toEqual([])
  })
})

describe('compactWork / workSummary', () => {
  const text = (id: string, t = 'hi'): WidgetTurnEvent => ({ id, type: 'text', text: t, done: true })
  const think = (id: string, done = true): WidgetTurnEvent => ({ id, type: 'thinking', text: 'scratch', done })

  it("folds a stretch of the builder's tool calls and reasoning into one work item, between prose", () => {
    const events: WidgetTurnEvent[] = [
      text('a', 'Voy a empezar por la base.'),
      think('th1'),
      tool({ id: 'r1', name: 'read_file', input: { path: 'index.js' } }),
      tool({ id: 'w1', name: 'write_file', input: { path: 'lib/a.js' }, meta: { lines: 40 } }),
      { id: 's2', type: 'slice', n: 2, reason: 'time' },
      tool({ id: 'e1', name: 'edit_file', input: { path: 'lib/a.js' }, meta: { added: 3, removed: 1 } }),
      text('b', 'Listo.')
    ]
    const items = compactWork(groupEvents(events))
    expect(items.map((i) => i.kind)).toEqual(['event', 'work', 'event'])
    const work = items[1]!
    if (work.kind !== 'work') throw new Error('expected work')
    expect(work.events.map((e) => e.id)).toEqual(['th1', 'r1', 'w1', 's2', 'e1'])
    const sum = workSummary(work.events)
    expect(sum.files).toBe(1)
    expect(sum.lines).toBe(43)
    expect(sum.counts).toMatchObject({ read: 1, wrote: 1, edited: 1 })
    expect(sum.running).toBeNull()
  })

  it('leaves a lone call as its own row and drops a quiet hand-over outside a fold', () => {
    const items = compactWork(groupEvents([
      { id: 's2', type: 'slice', n: 2, reason: 'time' },
      tool({ id: 'r1' }),
      text('a'),
      { id: 's3', type: 'slice', n: 3, reason: 'retry' }
    ]))
    expect(items.map((i) => (i.kind === 'event' ? i.event.id : i.kind))).toEqual(['r1', 'a', 's3'])
  })

  it("never folds a subagent's rows (they live in its card) and reports the call in flight", () => {
    const events: WidgetTurnEvent[] = [
      { id: 'agent:x', type: 'agent', role: 'research', status: 'working' },
      tool({ id: 'x1', agent: 'x' }),
      tool({ id: 'x2', agent: 'x' }),
      tool({ id: 'b1', name: 'list_files' }),
      tool({ id: 'b2', name: 'write_file', status: 'running', input: { path: 'index.js' } })
    ]
    const items = compactWork(groupEvents(events))
    expect(items.map((i) => i.kind)).toEqual(['task', 'work'])
    const work = items[1]!
    if (work.kind !== 'work') throw new Error('expected work')
    expect(workSummary(work.events).running?.id).toBe('b2')
  })
})
