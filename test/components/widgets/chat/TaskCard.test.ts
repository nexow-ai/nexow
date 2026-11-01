import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatTaskCard from '~/components/widgets/chat/TaskCard.vue'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'

const stubs = { UIcon: true, WidgetsChatToolRow: { props: ['event', 'nested'], template: '<div class="tool-row-stub" :data-name="event.name" />' } }
const agent = (over: Partial<Extract<WidgetTurnEvent, { type: 'agent' }>>): Extract<WidgetTurnEvent, { type: 'agent' }> => ({
  id: 'agent:tu1', type: 'agent', role: 'research', status: 'done', ...over
})
const tools: Extract<WidgetTurnEvent, { type: 'tool' }>[] = [
  { id: 'c1', type: 'tool', name: 'probe_url', status: 'done', agent: 'tu1' },
  { id: 'c2', type: 'tool', name: 'read_file', status: 'done', agent: 'tu1' }
]
const mount = (props: any) => mountSuspended(WidgetsChatTaskCard, { props, global: { stubs } })

describe('WidgetsChatTaskCard', () => {
  it('summarises a finished research agent and nests its tools on expand', async () => {
    const w = await mount({ agent: agent({ title: 'find a tides API', tokens: 4100, ms: 22_000, summary: 'ENDPOINT: x' }), tools })
    expect(w.find('.wc-tool-name').text()).toBe('Research')
    expect(w.find('.wc-arg').text()).toBe('find a tides API')
    expect(w.find('.wc-result').text()).toBe('2 tool uses · 4.1k tokens · 22s')
    expect(w.find('.tool-row-stub').exists()).toBe(false)
    await w.find('.wc-row-head').trigger('click')
    expect(w.findAll('.tool-row-stub').map((r) => r.attributes('data-name'))).toEqual(['probe_url', 'read_file'])
    expect(w.find('.wc-task-report').text()).toBe('ENDPOINT: x')
  })

  it('a working agent pulses and says so', async () => {
    const w = await mount({ agent: agent({ status: 'working' }), tools: [] })
    expect(w.find('.wc-bullet').classes()).toContain('wc-bullet--run')
    expect(w.find('.wc-result').text()).toBe('working…')
  })

  it('the verifier reads as checks passed / issues found with its endpoint count', async () => {
    const clean = await mount({ agent: agent({ id: 'agent:verifier', role: 'verifier', issues: 0 }), tools: [tools[0]!] })
    expect(clean.find('.wc-tool-name').text()).toBe('Verifier')
    expect(clean.find('.wc-result').text()).toBe('checks passed · 1 endpoint')
    const dirty = await mount({ agent: agent({ id: 'agent:verifier', role: 'verifier', issues: 2 }), tools: [] })
    expect(dirty.find('.wc-result').text()).toBe('2 issues found')
    const one = await mount({ agent: agent({ id: 'agent:verifier', role: 'verifier', issues: 1 }), tools: [] })
    expect(one.find('.wc-result').text()).toBe('1 issue found')
    expect(dirty.find('.wc-bullet').classes()).toContain('wc-bullet--err')
  })

  it('a failed agent is marked failed in the error tone', async () => {
    const w = await mount({ agent: agent({ status: 'failed', role: 'review' }), tools: [] })
    expect(w.find('.wc-result').text()).toContain('failed')
    expect(w.find('.wc-result').classes()).toContain('wc-result--error')
  })
})

describe('WidgetsChatTaskCard — a build agent', () => {
  const logStubs = {
    ...stubs,
    WidgetsChatThinkingRow: { props: ['event'], template: '<div class="log-row" data-kind="thinking">{{ event.text }}</div>' },
    WidgetsChatTextRow: { props: ['text', 'active'], template: '<div class="log-row" data-kind="text">{{ text }}</div>' },
    WidgetsChatToolRow: { props: ['event', 'nested'], template: '<div class="log-row" data-kind="tool">{{ event.name }}</div>' }
  }
  const mountLog = (props: any) => mountSuspended(WidgetsChatTaskCard, { props, global: { stubs: logStubs } })
  const write = (id: string, path: string, status: 'running' | 'done'): Extract<WidgetTurnEvent, { type: 'tool' }> => ({
    id, type: 'tool', name: 'write_file', status, agent: 'tuA', input: { path }
  })

  it('shows its owned files — written ones checked — and what it is writing now', async () => {
    const rows: WidgetTurnEvent[] = [
      write('w1', 'lib/a.js', 'done'),
      { id: 'th', type: 'thinking', text: 'now the legend\nlayout the axis labels', agent: 'tuA', done: true },
      write('w2', 'lib/b.js', 'running')
    ]
    const w = await mountLog({
      agent: agent({ id: 'agent:tuA', role: 'build', status: 'working', title: 'chart', files: ['lib/a.js', 'lib/b.js'] }),
      tools: rows.filter((r) => r.type === 'tool'),
      rows
    })
    expect(w.find('.wc-tool-name').text()).toBe('Build')
    expect(w.find('.wc-result').text()).toBe('writing lib/b.js')
    const files = w.findAll('.wc-task-file')
    expect(files.map((f) => f.text())).toEqual(['lib/a.js', 'lib/b.js'])
    expect(files[0]!.classes()).toContain('wc-task-file--done')
    expect(files[1]!.classes()).not.toContain('wc-task-file--done')
    // The live line would only repeat "writing lib/b.js" — it stays out of the way.
    expect(w.find('.wc-task-latest').exists()).toBe(false)
  })

  it('expands to its FULL LOG in order — reasoning, prose and tool rows — without repeating the report', async () => {
    const rows: WidgetTurnEvent[] = [
      { id: 'th', type: 'thinking', text: 'plan', agent: 'tuA', done: true },
      write('w1', 'lib/a.js', 'done'),
      { id: 'tx', type: 'text', text: 'FILES: lib/a.js — renderA()', agent: 'tuA', done: true }
    ]
    const w = await mountLog({
      agent: agent({ id: 'agent:tuA', role: 'build', status: 'done', files: ['lib/a.js'], tokens: 1200, ms: 31_000, summary: 'FILES: lib/a.js — renderA()' }),
      tools: rows.filter((r) => r.type === 'tool'),
      rows
    })
    expect(w.find('.wc-result').text()).toBe('1 file written · 1 tool use · 1.2k tokens · 31s')
    await w.find('.wc-row-head').trigger('click')
    expect(w.findAll('.log-row').map((r) => r.attributes('data-kind'))).toEqual(['thinking', 'tool', 'text'])
    expect(w.find('.wc-task-report').exists()).toBe(false)
  })
})
