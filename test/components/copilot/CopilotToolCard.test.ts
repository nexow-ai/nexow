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
    // …with the prompt the Copilot sent the builder above it, in full.
    expect(wrapper.get('[data-testid="build-prompts"]').text()).toContain('chart BTC vs ETH')
  })

  it('lists every widget prompt of a whole-dashboard build', async () => {
    const wrapper = await mountSuspended(CopilotToolCard, {
      props: { event: toolEvent({ name: 'build_dashboard', title: 'build_dashboard', input: { name: 'Markets', widgets: [{ title: 'BTC', prompt: 'BTC candles' }, { prompt: 'ETH depth' }] } }) },
      global: { stubs }
    })
    await wrapper.find('button').trigger('click')
    const text = wrapper.get('[data-testid="build-prompts"]').text()
    expect(text).toContain('BTC candles')
    expect(text).toContain('ETH depth')
    expect(text).toContain('BTC')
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

  // A wire step's result is the text the model read — ids and English. The header says
  // what happened in the user's own words instead.
  describe('wire steps', () => {
    const wire = (over: Partial<ToolEvent>) => toolEvent({
      name: 'link_widgets',
      kind: 'link',
      title: 'widgets.link',
      input: { sourceWidgetId: 'w_9f2a', targetWidgetId: 'w_31bc', behavior: 'clicking a row sets the chart symbol' },
      ...over
    })
    const summary = (w: Awaited<ReturnType<typeof mountSuspended>>) => w.find('[data-testid="wire-summary"]')

    it('previews what it was asked to do, not the widget ids, while it runs', async () => {
      const wrapper = await mountSuspended(CopilotToolCard, { props: { event: wire({}) }, global: { stubs } })
      expect(wrapper.text()).toContain('clicking a row sets the chart symbol')
      expect(wrapper.text()).not.toContain('w_9f2a')
    })

    it('names the widgets and the wire once it is live', async () => {
      const meta = { id: 'l1', title: 'Symbol relay', sourceTitle: 'Watchlist', targetTitle: 'Chart', bidirectional: false, updated: false }
      const wrapper = await mountSuspended(CopilotToolCard, {
        props: { event: wire({ status: 'done', meta, resultText: 'Wired the widgets: "Symbol relay" (id l1)…' }) },
        global: { stubs }
      })
      expect(summary(wrapper).text()).toBe('Wired Watchlist → Chart · “Symbol relay”')
    })

    it('says a re-generated wire was rewired, both ways', async () => {
      const meta = { id: 'l1', title: 'Sync', sourceTitle: 'A', targetTitle: 'B', bidirectional: true, updated: true }
      const wrapper = await mountSuspended(CopilotToolCard, { props: { event: wire({ status: 'done', meta }) }, global: { stubs } })
      expect(summary(wrapper).text()).toBe('Rewired A ↔ B · “Sync”')
    })

    it('says it failed in plain words', async () => {
      const wrapper = await mountSuspended(CopilotToolCard, {
        props: { event: wire({ status: 'error', resultText: 'Link generation failed: model refused' }) },
        global: { stubs }
      })
      expect(summary(wrapper).text()).toBe("Couldn't wire these widgets")
    })

    it('counts the wires a list found, and the ones carrying nothing', async () => {
      const links = [
        { id: 'l1', title: 'x', sourceWidgetId: 'a', targetWidgetId: 'b', bidirectional: false, enabled: true, hasCode: true },
        { id: 'l2', title: 'y', sourceWidgetId: 'a', targetWidgetId: 'c', bidirectional: false, enabled: false, hasCode: true }
      ]
      const wrapper = await mountSuspended(CopilotToolCard, {
        props: { event: toolEvent({ name: 'list_links', kind: 'link', title: 'links.list', input: {}, status: 'done', meta: { links } }) },
        global: { stubs }
      })
      expect(summary(wrapper).text()).toBe('2 wires · 1 not carrying anything')

      const none = await mountSuspended(CopilotToolCard, {
        props: { event: toolEvent({ name: 'list_links', kind: 'link', title: 'links.list', input: {}, status: 'done', meta: { links: [] } }) },
        global: { stubs }
      })
      expect(summary(none).text()).toBe('No wires yet')
    })
  })
})
