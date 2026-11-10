// The crew board in the Copilot's main chat: a run_agents step renders as the board
// (not a plain tool card), one row per sub-agent with its status, current step,
// widgets and spend; Stop reaches that one lane; a row opens the lane's session, which
// is read-only (its answers would otherwise go to the MAIN conversation).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotEventItem from '~/components/copilot/CopilotEventItem.vue'
import CopilotCrewBoard from '~/components/copilot/CrewBoard.vue'
import CopilotCrewLane from '~/components/copilot/CrewLane.vue'
import CopilotCrewSession from '~/components/copilot/CrewSession.vue'
import type { CopilotCrew, CopilotCrewLane as Lane, CopilotEvent } from '~/copilot/copilotTypes'

const api = vi.hoisted(() => ({ send: vi.fn(), regenerate: vi.fn(), stopCrewLane: vi.fn(async () => true) }))

vi.mock('~/composables/copilot/useCopilot', () => ({
  useCopilot: () => ({
    send: api.send,
    regenerate: api.regenerate,
    stopCrewLane: api.stopCrewLane,
    isStreaming: computed(() => false)
  })
}))

const stubs = { UIcon: true, CodeBlock: true, CodeStreamView: true, UTooltip: { template: '<div><slot /></div>' } }

type ToolEvent = Extract<CopilotEvent, { type: 'tool' }>

function lane(over: Partial<Lane>): Lane {
  return { id: 'tu~0', index: 0, title: 'BTC chart', task: 'Build a BTC chart', status: 'working', rounds: 1, toolCount: 0, events: [], ...over }
}

function crewStep(crew: CopilotCrew, over: Partial<ToolEvent> = {}): ToolEvent {
  return { id: 'e1', type: 'tool', useId: 'tu', name: 'run_agents', kind: 'crew', title: 'crew.run', status: 'running', startedAt: 0, crew, ...over }
}

const now = Date.now()

describe('CopilotCrewBoard', () => {
  beforeEach(() => {
    api.stopCrewLane.mockClear()
  })

  it('renders a run_agents step as the crew board, not a tool card', async () => {
    const crew: CopilotCrew = { title: 'Crypto desk', startedAt: now, lanes: [lane({}), lane({ id: 'tu~1', index: 1, title: 'ETH chart' })] }
    const wrapper = await mountSuspended(CopilotEventItem, { props: { event: crewStep(crew) }, global: { stubs } })
    expect(wrapper.findComponent({ name: 'CopilotCrewBoard' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'CopilotToolCard' }).exists()).toBe(false)
    expect(wrapper.text()).toContain('Crypto desk')
    expect(wrapper.text()).toContain('BTC chart')
    expect(wrapper.text()).toContain('ETH chart')
  })

  it('shows progress while running and folds to one summary line when every lane settled', async () => {
    const running: CopilotCrew = {
      startedAt: now - 5000,
      lanes: [
        lane({ status: 'done', startedAt: now - 5000, endedAt: now - 1000, credits: 40, widgets: [{ id: 'w1', title: 'BTC' }] }),
        lane({ id: 'tu~1', index: 1, status: 'working', startedAt: now - 4000 })
      ]
    }
    const wrapper = await mountSuspended(CopilotCrewBoard, { props: { event: crewStep(running) }, global: { stubs } })
    expect(wrapper.text()).toMatch(/1\/2/)

    const settled: CopilotCrew = { ...running, endedAt: now, lanes: running.lanes.map((l) => ({ ...l, status: 'done', endedAt: l.endedAt ?? now })) }
    await wrapper.setProps({ event: crewStep(settled, { status: 'done' }) })
    // The fold: agents · work in wall · widgets · spend, on one line.
    expect(wrapper.text()).toMatch(/2 agents/)
    expect(wrapper.text()).toMatch(/of work in/)
    expect(wrapper.text()).toMatch(/1 widget/)
  })
})

describe('CopilotCrewLane', () => {
  it('shows the current step, widget chips and spend, and stops just this lane', async () => {
    const wrapper = await mountSuspended(CopilotCrewLane, {
      props: {
        lane: lane({ live: 'widget.create · BTC 1h candles', toolCount: 3, credits: 120, widgets: [{ id: 'w1', title: 'BTC chart' }], startedAt: now - 2000 }),
        crewStart: now - 2000,
        wallMs: 2000,
        now
      },
      global: { stubs }
    })
    expect(wrapper.text()).toContain('widget.create · BTC 1h candles')
    expect(wrapper.text()).toContain('BTC chart')
    expect(wrapper.text()).toMatch(/3 tools/)
    expect(wrapper.text()).toMatch(/120 credits/)
    const stop = wrapper.find('button[aria-label="Stop this agent"]')
    expect(stop.exists()).toBe(true)
    await stop.trigger('click')
    expect(api.stopCrewLane).toHaveBeenCalledWith('tu~0')
  })

  it('offers no Stop once the lane settled, and says why it failed', async () => {
    const wrapper = await mountSuspended(CopilotCrewLane, {
      props: { lane: lane({ status: 'failed', error: 'not enough credits for this agent' }), crewStart: now, wallMs: 0, now },
      global: { stubs }
    })
    expect(wrapper.find('button[aria-label="Stop this agent"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('not enough credits for this agent')
  })

  it('emits open when the row is clicked', async () => {
    const wrapper = await mountSuspended(CopilotCrewLane, {
      props: { lane: lane({}), crewStart: now, wallMs: 0, now },
      global: { stubs }
    })
    await wrapper.find('button[aria-label^="Open the session"]').trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)
  })
})

describe('CopilotCrewSession', () => {
  it('renders the lane\'s task, details and timeline read-only', async () => {
    const events: CopilotEvent[] = [
      { id: 't1', type: 'text', text: 'Fetching candles', done: true },
      {
        id: 's1',
        type: 'tool',
        useId: 'x',
        name: 'create_widget',
        kind: 'build',
        title: 'widget.create',
        status: 'done',
        startedAt: 0,
        ask: { question: 'Candles or line?', options: ['Candles', 'Line'] }
      }
    ]
    const wrapper = await mountSuspended(CopilotCrewSession, {
      props: {
        lane: lane({ status: 'done', model: 'claude-sonnet-5-5', rounds: 3, toolCount: 1, startedAt: now - 9000, firstByteAt: now - 8000, endedAt: now, usage: { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 900, cacheWriteTokens: 0 }, report: 'RESULT: built', events }),
        now
      },
      global: { stubs: { ...stubs, USlideover: { template: '<div><slot name="body" /></div>' } } }
    })
    const text = wrapper.text()
    expect(text).toContain('Build a BTC chart')
    expect(text).toContain('claude-sonnet-5-5')
    expect(text).toContain('1,200 / 300')
    expect(text).toContain('Fetching candles')
    expect(text).toContain('RESULT: built')
    // Every item is read-only: the lane's question cannot be answered from here.
    const items = wrapper.findAllComponents({ name: 'CopilotEventItem' })
    expect(items.length).toBeGreaterThan(0)
    expect(items.every((i) => i.props('readonly') === true)).toBe(true)
  })
})
