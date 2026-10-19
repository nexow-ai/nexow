// @vitest-environment node
import { afterEach, describe, it, expect, vi } from 'vitest'
import {
  CONSOLE_PLOT_MARKER,
  NO_CONSOLE_RESULT,
  __resetWidgetConsoles,
  answerBrowserTool,
  noteWidgetConsoleLog,
  plotFromConsoleValue,
  registerWidgetConsole,
  runWidgetConsole,
  wrapRunJsSource
} from '~/composables/widgets/useWidgetConsole'

afterEach(() => __resetWidgetConsoles())

const runner = (impl: (source: string) => Promise<{ ok: boolean; value: string; kind: 'string' | 'number' | 'error' | 'object' }>) => ({ run: impl })

describe('runWidgetConsole', () => {
  it('wraps the code as an async body and formats console output + the result', async () => {
    let seen = ''
    registerWidgetConsole('w1', runner(async (source) => {
      seen = source
      noteWidgetConsoleLog('w1', { level: 'log', message: 'fetching…', time: 1 })
      noteWidgetConsoleLog('w1', { level: 'warn', message: 'slow', time: 2 })
      return { ok: true, value: '42', kind: 'number' }
    }))
    const { text, outcome } = await runWidgetConsole('w1', { code: 'return 42' })
    expect(seen).toContain('return 42')
    expect(seen).toContain(CONSOLE_PLOT_MARKER)
    expect(outcome).toMatchObject({ ok: true, value: '42', logs: ['fetching…', '[warn] slow'], plot: null })
    expect(text).toBe('console:\nfetching…\n[warn] slow\n\nresult (number): 42')
  })
  it('turns a returned { plot } into a chart and a short result', async () => {
    const payload = JSON.stringify({ plot: { type: 'line', series: [{ name: 'a', values: [1, 2] }] } })
    registerWidgetConsole('w1', runner(async () => ({ ok: true, value: `'${CONSOLE_PLOT_MARKER}${payload}'`, kind: 'string' })))
    const { outcome } = await runWidgetConsole('w1', { code: 'return { plot: {} }' })
    expect(outcome.plot).toMatchObject({ type: 'line' })
    expect(outcome.value).toBe('{ plot }')
    expect(plotFromConsoleValue(`"${CONSOLE_PLOT_MARKER}${payload.replace(/"/g, '\\"')}"`)).toMatchObject({ type: 'line' })
    expect(plotFromConsoleValue('nothing')).toBeNull()
  })
  it('reports an error result, never throws', async () => {
    registerWidgetConsole('w1', runner(async () => { throw new Error('Evaluation timed out') }))
    const { text, outcome } = await runWidgetConsole('w1', { code: 'while(true){}' })
    expect(outcome.ok).toBe(false)
    expect(text).toBe('error: Evaluation timed out')
    expect((await runWidgetConsole('w1', { code: '   ' })).text).toContain('run_js needs `code`')
  })
  it('waits briefly for a console to register, then gives up with a readable result', async () => {
    const pending = runWidgetConsole('w2', { code: 'return 1' }, { waitMs: 30 })
    registerWidgetConsole('w2', runner(async () => ({ ok: true, value: '1', kind: 'number' })))
    expect((await pending).text).toBe('result (number): 1')
    expect((await runWidgetConsole('w3', { code: 'return 1' }, { waitMs: 5 })).text).toBe(NO_CONSOLE_RESULT)
  })
  it('truncates the code it hands to the frame', () => {
    expect(wrapRunJsSource('x'.repeat(50_000)).length).toBeLessThan(21_000)
  })
})

describe('answerBrowserTool', () => {
  it('runs the parked call, posts the result once per call, and reports a plot', async () => {
    registerWidgetConsole('w1', runner(async () => ({ ok: true, value: '7', kind: 'number' })))
    const post = vi.fn(async () => ({ ok: true }))
    const onPlot = vi.fn()
    const ask = { jobId: 'job-1', toolUseId: 'tu_1', name: 'run_js' as const, input: { code: 'return 7' } }
    expect(await answerBrowserTool('w1', ask, { post, onPlot })).toBe(true)
    expect(post).toHaveBeenCalledWith('job-1', { toolUseId: 'tu_1', result: 'result (number): 7' })
    // The same ask arriving again (wire record + row mirror) is answered once.
    expect(await answerBrowserTool('w1', ask, { post })).toBe(false)
    expect(post).toHaveBeenCalledTimes(1)
    expect(onPlot).not.toHaveBeenCalled()
  })
  it('a failed post is swallowed (the loop times out into a readable error)', async () => {
    registerWidgetConsole('w1', runner(async () => ({ ok: true, value: '7', kind: 'number' })))
    const post = vi.fn(async () => { throw new Error('offline') })
    expect(await answerBrowserTool('w1', { jobId: 'j', toolUseId: 'x', name: 'run_js', input: { code: '1' } }, { post })).toBe(false)
  })
})

describe('serialization', () => {
  it('runs overlapping calls for one widget one after another, each with its own console lines', async () => {
    const order: string[] = []
    registerWidgetConsole('w1', runner(async (source) => {
      const tag = source.includes('first') ? 'first' : 'second'
      order.push(`start:${tag}`)
      noteWidgetConsoleLog('w1', { level: 'log', message: tag, time: 1 })
      await new Promise((r) => setTimeout(r, tag === 'first' ? 20 : 1))
      order.push(`end:${tag}`)
      return { ok: true, value: tag, kind: 'string' }
    }))
    const [a, b] = await Promise.all([
      runWidgetConsole('w1', { code: "return 'first'" }),
      runWidgetConsole('w1', { code: "return 'second'" })
    ])
    expect(order).toEqual(['start:first', 'end:first', 'start:second', 'end:second'])
    expect(a.outcome.logs).toEqual(['first'])
    expect(b.outcome.logs).toEqual(['second'])
  })
})
