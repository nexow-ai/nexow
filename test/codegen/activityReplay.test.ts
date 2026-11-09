// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { createActivityReplayer } from '~/codegen/activityReplay'
import { encodeActivity } from '~/codegen/activity'
import { createTurnRecorder, type TurnRecorder } from '~/codegen/turnEvents'

// A continued build slice streams the generate route's wire format; following it live is
// this replay — records and prose into a recorder, in arrival order, plus the outcome.
describe('createActivityReplayer', () => {
  it('replays records and prose in arrival order, across chunk splits', () => {
    let r: TurnRecorder = createTurnRecorder()
    const rep = createActivityReplayer({ recorder: () => r, onSnapshot: (events) => { r = createTurnRecorder({ seed: events }) } })
    const wire = [
      encodeActivity({ t: 'snapshot', events: [{ id: 'old', type: 'text', text: 'slice one', done: true }] }),
      encodeActivity({ t: 'thinking', d: 'Thinking hard.' }),
      'Writing the ',
      'chart.',
      encodeActivity({ t: 'tool', name: 'write_file', id: 'w1', args: { path: 'lib/a.js' } }),
      encodeActivity({ t: 'agent', id: 'tuA', state: 'working', role: 'build', files: ['lib/a.js'] }),
      encodeActivity({ t: 'agent-log', id: 'tuA', kind: 'text', d: 'report' }),
      encodeActivity({ t: 'tool', name: 'write_file', id: 'w1', done: true, ok: true, args: { path: 'lib/a.js' }, result: 'Wrote lib/a.js (3 lines, 9 chars).' }),
      '\fNext round.',
      encodeActivity({ t: 'continue', jobId: 'job-1', slice: 3 })
    ].join('')
    // Split mid-record to prove a half-arrived record waits for the rest.
    const cut = wire.indexOf('Thinking') + 3
    rep.feed(wire.slice(0, cut))
    rep.feed(wire.slice(cut))
    rep.end()

    const ev = r.events()
    expect(ev.map((e) => e.type)).toEqual(['text', 'thinking', 'text', 'tool', 'agent', 'text', 'text'])
    expect(ev[0]).toMatchObject({ id: 'old', text: 'slice one' })
    expect(ev[2]).toMatchObject({ text: 'Writing the chart.', done: true })
    expect(ev[3]).toMatchObject({ name: 'write_file', status: 'done', meta: { lines: 3 } })
    expect(ev[5]).toMatchObject({ agent: 'tuA', text: 'report' })
    expect(ev[6]).toMatchObject({ text: 'Next round.' })
    expect(rep.outcome).toMatchObject({ continued: { jobId: 'job-1', slice: 3 }, persisted: null, failure: null })
  })

  it('reports a finished turn and ignores the usage trailer', () => {
    const r = createTurnRecorder()
    const rep = createActivityReplayer({ recorder: () => r })
    rep.feed(`Done.\x1f{"inputTokens":1}${encodeActivity({ t: 'persisted', versionId: 'v9' })}${encodeActivity({ t: 'done' })}`)
    expect(r.events()).toEqual([expect.objectContaining({ type: 'text', text: 'Done.' })])
    expect(rep.outcome).toMatchObject({ persisted: { versionId: 'v9' }, done: true })
  })
})

describe('createActivityReplayer — a continued slice keeps the board', () => {
  const record = (ev: unknown) => `\x1e${JSON.stringify(ev)}\n`
  it('applies the acknowledgement, the plan and the line an agent is writing', () => {
    const recorder = createTurnRecorder()
    const replay = createActivityReplayer({ recorder: () => recorder })
    replay.feed(record({ t: 'ack', d: 'On it.' }))
    replay.feed(record({ t: 'plan', plan: { team: 'plan', title: 'Desk', agents: [{ id: 'plan~1', title: 'A', files: ['a.js'] }] } }))
    replay.feed(record({ t: 'agent', id: 'plan~1', state: 'working', role: 'build', team: 'plan', at: 5 }))
    replay.feed(record({ t: 'agent-log', id: 'plan~1', kind: 'code', path: 'a.js', line: 'const a', lines: 3 }))
    const events = recorder.events()
    expect(events[0]).toMatchObject({ type: 'text', ack: true })
    expect(events[1]).toMatchObject({ type: 'plan', title: 'Desk' })
    expect(events[2]).toMatchObject({ type: 'agent', team: 'plan', startedAt: 5, live: { line: 'const a' } })
  })
})
