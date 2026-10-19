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
