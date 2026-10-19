// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { runWidgetToolLoop, WIDGET_CHAT_TOOLS, type AnthropicLike } from '~/codegen/widgetToolLoop'
import type { PlotSpec } from '~/codegen/replTool'

// plot_data is loop-internal (no executor), run_js is executed by the caller with the
// tool_use id in the call context — the id is what the browser round trip is keyed by.
type Turn = { text?: string[]; content?: unknown[]; stopReason?: string }
function client(turns: Turn[]) {
  let i = 0
  return {
    messages: {
      stream() {
        const turn = turns[i++] ?? { text: [] }
        return {
          on(event: string, cb: (d: string) => void) {
            if (event === 'text') for (const d of turn.text ?? []) cb(d)
            return this
          },
          finalMessage: async () => ({ content: turn.content ?? [], usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: turn.stopReason ?? 'end_turn' })
        }
      }
    }
  } as unknown as AnthropicLike
}
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input })
const history = [{ role: 'user' as const, content: [{ type: 'text', text: 'CARDS', cache_control: { type: 'ephemeral' } }] }, { role: 'user' as const, content: 'how much is BTC?' }]

function run(turns: Turn[], extra: Record<string, unknown> = {}) {
  const plots: PlotSpec[] = []
  const executed: { name: string; ctx?: { toolUseId?: string; agent?: string } }[] = []
  const ends: { name: string; ok: boolean; result: string }[] = []
  const executeTool = vi.fn(async (name: string, _input: Record<string, unknown>, ctx?: { toolUseId?: string; agent?: string }) => {
    executed.push({ name, ctx })
    return 'console:\nhi\n\nresult (number): 42'
  })
  const promise = runWidgetToolLoop({
    client: client(turns),
    model: 'claude-sonnet-4-6',
    maxTokens: 64_000,
    system: 'sys',
    userContent: '',
    history,
    tools: WIDGET_CHAT_TOOLS,
    maxRounds: 4,
    executeTool,
    onDelta: () => {},
    onPlot: (spec) => { plots.push(spec) },
    onToolEnd: (e) => { ends.push({ name: e.name, ok: e.ok, result: e.result }) },
    ...extra
  })
  return { promise, plots, executed, ends, executeTool }
}

describe('plot_data', () => {
  it('validates the spec inside the loop, reports it and tells the model what was drawn', async () => {
    const { promise, plots, ends } = run([
      { content: [toolUse('p1', 'plot_data', { type: 'bar', title: 'BTC', series: [{ name: 'close', values: [1, 2, 3] }] })] },
      { text: ['Here is the chart.'] }
    ])
    await expect(promise).resolves.toBe('Here is the chart.')
    expect(plots).toEqual([{ type: 'bar', title: 'BTC', series: [{ name: 'close', values: [1, 2, 3] }] }])
    expect(ends[0]).toMatchObject({ name: 'plot_data', ok: true, result: 'Plotted 1 series (3 points) as a bar chart in the chat.' })
  })
  it('refuses an unusable spec without reaching any executor', async () => {
    const { promise, plots, executed, ends } = run([
      { content: [toolUse('p1', 'plot_data', { type: 'pie', series: [] })] },
      { text: ['ok'] }
    ])
    await promise
    expect(plots).toEqual([])
    expect(executed).toEqual([])
    expect(ends[0]).toMatchObject({ name: 'plot_data', ok: false })
    expect(ends[0]!.result).toContain('plot_data needs type')
  })
})

describe('run_js', () => {
  it('goes to the executor with the tool_use id in the call context and feeds the result back', async () => {
    const { promise, executed, executeTool } = run([
      { content: [toolUse('tu_42', 'run_js', { code: 'return 42', note: 'price check' })] },
      { text: ['It is 42.'] }
    ])
    await expect(promise).resolves.toBe('It is 42.')
    expect(executed).toEqual([{ name: 'run_js', ctx: { toolUseId: 'tu_42' } }])
    expect(executeTool).toHaveBeenCalledTimes(1)
  })
  it('is allowed in plan mode (it changes nothing)', async () => {
    const { promise, executed } = run([
      { content: [toolUse('tu_1', 'run_js', { code: 'return 1' })] },
      { text: ['Plan: …\nOptions: Build it · Adjust'] }
    ], { plan: true })
    await promise
    expect(executed.map((e) => e.name)).toEqual(['run_js'])
  })
})
