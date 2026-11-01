import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatAgentTeam from '~/components/widgets/chat/AgentTeam.vue'
import type { TaskItem } from '~/widgets/chatTranscript'

// Parallel build agents read as ONE board: progress across the team, then a card each.
const task = (id: string, status: 'working' | 'done' | 'failed', extra: Partial<TaskItem['agent']> = {}, wrote: string[] = []): TaskItem => {
  const tools = wrote.map((path, i) => ({ id: `${id}-w${i}`, type: 'tool' as const, name: 'write_file', status: 'done' as const, agent: id, input: { path } }))
  return { kind: 'task', agent: { id: `agent:${id}`, type: 'agent', role: 'build', status, ...extra }, tools, rows: tools }
}
const stubs = { UIcon: true, WidgetsChatTaskCard: { props: ['agent'], template: '<div class="card-stub" :data-id="agent.id" />' } }

describe('WidgetsChatAgentTeam', () => {
  it('heads the team with done/total, files, tokens and a progress bar, then one card per agent', async () => {
    const w = await mountSuspended(WidgetsChatAgentTeam, {
      props: { id: 'team:a', tasks: [task('a', 'done', { tokens: 1500, ms: 40_000 }, ['lib/a.js']), task('b', 'working')] },
      global: { stubs }
    })
    expect(w.find('.wc-tool-name').text()).toBe('Team')
    expect(w.find('.wc-head-text').text()).toContain('2 agents in parallel')
    expect(w.find('.wc-result').text()).toBe('1/2 done · 1 file written · 1.5k tokens')
    expect(w.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('50')
    expect(w.find('.wc-bullet').classes()).toContain('wc-bullet--run')
    expect(w.findAll('.card-stub').map((c) => c.attributes('data-id'))).toEqual(['agent:a', 'agent:b'])
  })

  it('a finished team shows its wall time (the slowest agent, not the sum) and any failures', async () => {
    const w = await mountSuspended(WidgetsChatAgentTeam, {
      props: { id: 'team:a', tasks: [task('a', 'done', { ms: 40_000 }), task('b', 'failed', { ms: 65_000 })] },
      global: { stubs }
    })
    expect(w.find('.wc-result').text()).toBe('2/2 done · 1 failed · 1m 05s')
    expect(w.find('.wc-bullet').classes()).toContain('wc-bullet--err')
  })
})
