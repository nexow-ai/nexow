// A build step in the Copilot timeline is not a tool call you inspect — it is the
// app writing a program. These assert the swap that makes that true: a step bound
// to a widget build opens itself and shows the code window instead of the tool's
// input JSON, and every other step keeps the ordinary input/result view.
import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotToolCard from '~/components/copilot/CopilotToolCard.vue'
import type { CopilotEvent } from '~/copilot/copilotTypes'

// The build window reaches IndexedDB for the saved version when nothing is
// streaming; stub it so these stay about the rendering decision.
vi.mock('~/widgets/db', () => ({
  getActiveVersion: vi.fn(async () => ({ id: 'v1', code: 'export function render() {}' }))
}))

const stubs = {
  UIcon: true,
  CodeBlock: true,
  // The streaming window itself is CodeStreamView's job (Shiki + rAF camera);
  // here we only care that the build card is the thing being rendered.
  CodeStreamView: true
}

type ToolEvent = Extract<CopilotEvent, { type: 'tool' }>

function toolEvent(over: Partial<ToolEvent> = {}): ToolEvent {
  return {
    id: 'e1',
    type: 'tool',
    useId: 'u1',
    name: 'create_widget',
    kind: 'build',
    title: 'create_widget',
    input: { prompt: 'chart BTC vs ETH' },
    status: 'running',
    startedAt: Date.now(),
    ...over
  } as ToolEvent
}

describe('CopilotToolCard', () => {
  it('shows the live code window — not the input JSON — for a widget build', async () => {
    const wrapper = await mountSuspended(CopilotToolCard, {
      props: { event: toolEvent({ build: { widgetId: 'w9', mode: 'create' } }) },
      global: { stubs }
    })
    // Opened by itself: a card you must expand mid-stream shows you nothing.
    expect(wrapper.findComponent({ name: 'CopilotBuildStream' }).exists()).toBe(true)
    expect(wrapper.text()).not.toContain('"prompt"')
  })

  it('renders a build result as a caption, not a second code block', async () => {
    const wrapper = await mountSuspended(CopilotToolCard, {
      props: {
        event: toolEvent({
          build: { widgetId: 'w9', mode: 'create' },
          status: 'done',
          resultText: 'Created the widget "BTC vs ETH" (id w9) on the active screen.',
          durationMs: 4200
        })
      },
      global: { stubs }
    })
    expect(wrapper.text()).toContain('Created the widget')
    expect(wrapper.findAllComponents({ name: 'CodeBlock' })).toHaveLength(0)
  })

  it('keeps the input/result view for an ordinary tool step', async () => {
    const wrapper = await mountSuspended(CopilotToolCard, {
      props: {
        event: toolEvent({
          name: 'query_database',
          kind: 'db',
          title: 'clickhouse.query',
          input: { sql: 'SELECT 1' },
          status: 'done',
          resultText: '1 row'
        })
      },
      global: { stubs }
    })
    // Collapsed until asked: a data step's payload is reference material.
    expect(wrapper.findComponent({ name: 'CopilotBuildStream' }).exists()).toBe(false)
    expect(wrapper.findAllComponents({ name: 'CodeBlock' })).toHaveLength(0)
    await wrapper.get('button').trigger('click')
    expect(wrapper.findAllComponents({ name: 'CodeBlock' }).length).toBeGreaterThan(0)
  })
})
