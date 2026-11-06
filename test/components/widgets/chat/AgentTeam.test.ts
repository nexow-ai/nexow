import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatAgentTeam from '~/components/widgets/chat/AgentTeam.vue'
import type { TaskItem, TeamItem } from '~/widgets/chatTranscript'

// Agents that ran in parallel read as ONE board on a shared clock.
const task = (id: string, status: 'working' | 'done' | 'failed' | 'stopped', extra: Partial<TaskItem['agent']> = {}, wrote: string[] = []): TaskItem => {
  const tools = wrote.map((path, i) => ({ id: `${id}-w${i}`, type: 'tool' as const, name: 'write_file', status: 'done' as const, input: { path }, meta: { lines: 10 }, agent: id, at: (extra.startedAt ?? 0) + 1 }))
  return { kind: 'task', agent: { id: `agent:${id}`, type: 'agent', role: 'build', status, title: id, ...extra }, tools, rows: tools }
}
const NOW = Date.now()
const plan: TeamItem['plan'] = {
  id: 'plan:plan', type: 'plan', team: 'plan', title: 'BTC desk', at: NOW - 30_000,
  agents: [{ id: 'plan~1', title: 'Chart', files: ['lib/chart.js'] }, { id: 'plan~2', title: 'Orders', files: ['lib/orders.js'] }]
}
const mount = (props: Record<string, unknown>) => mountSuspended(WidgetsChatAgentTeam, { props: { id: 'team:a', tasks: [], ...props } as never })

describe('WidgetsChatAgentTeam', () => {
  it('heads a running board with the plan title, the agent count and the progress', async () => {
    const w = await mount({ plan, pending: true, tasks: [task('plan~1', 'working', { startedAt: NOW - 20_000 })] })
    expect(w.find('.wc-tool-name').text()).toBe('BTC desk')
    expect(w.find('.wc-head-text').text()).toContain('2 agents in parallel')
    expect(w.find('.wc-board-clock').text()).toContain('0/2 done')
    expect(w.find('.wc-bullet').classes()).toContain('wc-bullet--run')
  })

  it('shows planned agents as waiting before they start, in plan order', async () => {
    const w = await mount({ plan, pending: true })
    const lanes = w.findAll('.wc-lane')
    expect(lanes.map((l) => l.attributes('data-lane'))).toEqual(['agent:plan~1', 'agent:plan~2'])
    expect(lanes.map((l) => l.attributes('data-status'))).toEqual(['waiting', 'waiting'])
    expect(lanes[0]!.text()).toContain('waiting')
  })

  it('places lanes on the shared clock, so overlap is visible', async () => {
    const w = await mount({
      plan,
      pending: true,
      tasks: [task('plan~1', 'done', { startedAt: NOW - 30_000, ms: 10_000 }), task('plan~2', 'working', { startedAt: NOW - 20_000 })]
    })
    const bars = w.findAll('.wc-lane-bar')
    expect(bars[0]!.attributes('style')).toContain('left: 0%')
    expect(bars[1]!.attributes('style')).not.toContain('left: 0%')
    expect(w.findAll('.wc-board-tick').length).toBeGreaterThan(0)
  })

  it('shows the line an agent is writing, and the file it is on', async () => {
    const w = await mount({
      plan,
      pending: true,
      tasks: [task('plan~1', 'working', { startedAt: NOW - 5_000, live: { path: 'lib/chart.js', line: 'drawCandles(ctx, series) {', lines: 214 } })]
    })
    expect(w.find('.wc-lane-live--code').text()).toContain('drawCandles(ctx, series) {')
    // The row is narrow, so it shows the file's name; the full path stays on hover.
    expect(w.find('.wc-lane-file').text()).toContain('chart.js')
    expect(w.find('.wc-lane-file').attributes('title')).toBe('lib/chart.js')
    expect(w.find('.wc-lane-file').text()).toContain('+214')
  })

  it('folds once settled, to what the parallelism bought', async () => {
    const w = await mount({
      plan,
      tasks: [
        task('plan~1', 'done', { startedAt: NOW - 30_000, ms: 28_000, tokens: 1500 }, ['lib/chart.js']),
        task('plan~2', 'done', { startedAt: NOW - 29_000, ms: 27_000 }, ['lib/orders.js'])
      ]
    })
    expect(w.findAll('.wc-lane')).toHaveLength(0)
    const head = w.find('.wc-head-text').text()
    expect(head).toContain('2 agents')
    expect(head).toMatch(/of work in/)
    expect(head).toContain('2 files written')
    await w.find('.wc-board-head').trigger('click')
    expect(w.findAll('.wc-lane')).toHaveLength(2)
  })

  it('reports failures on the settled line and in its tone', async () => {
    const w = await mount({ tasks: [task('a', 'done', { ms: 40_000 }), task('b', 'failed', { ms: 65_000 })] })
    expect(w.find('.wc-head-text').text()).toContain('1 failed')
    expect(w.find('.wc-bullet').classes()).toContain('wc-bullet--err')
  })

  it('does not call a stopped agent a failure: the build carried on', async () => {
    const w = await mount({ tasks: [task('a', 'done', { ms: 40_000 }), task('b', 'stopped', { ms: 10_000 })] })
    expect(w.find('.wc-head-text').text()).not.toContain('failed')
    expect(w.find('.wc-bullet').classes()).toContain('wc-bullet--ok')
  })

  it('still renders a stored turn from before lanes stamped their start', async () => {
    const w = await mount({ tasks: [task('a', 'done', { ms: 40_000 }), task('b', 'done', { ms: 41_000 })] })
    await w.find('.wc-board-head').trigger('click')
    expect(w.findAll('.wc-lane')).toHaveLength(2)
    expect(w.find('.wc-board-axis').exists()).toBe(false)
  })
})
