// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { PLOT_MAX_POINTS, PLOT_MAX_SERIES, RUN_JS_RESULT_MAX_CHARS, formatEvalResult, isPendingBrowserTool, parsePlotSpec, plotFromValue } from '~/codegen/replTool'

describe('parsePlotSpec', () => {
  it('validates, caps and normalises', () => {
    const spec = parsePlotSpec({
      type: 'line',
      title: '  BTC  ',
      unit: 'USD',
      x: ['a', 2, { bad: true }],
      series: [
        { name: 'close', values: [1, 2, 'x', Number.POSITIVE_INFINITY] },
        { values: [] },
        { name: 'nan only', values: ['a'] },
        ...Array.from({ length: PLOT_MAX_SERIES + 2 }, (_, i) => ({ name: `s${i}`, values: Array.from({ length: PLOT_MAX_POINTS + 5 }, () => 1) }))
      ]
    })
    expect(spec).not.toBeNull()
    expect(spec!.title).toBe('BTC')
    expect(spec!.x).toEqual(['a', 2, '[object Object]'])
    expect(spec!.series[0]).toEqual({ name: 'close', values: [1, 2, Number.NaN, Number.NaN] })
    expect(spec!.series).toHaveLength(PLOT_MAX_SERIES)
    expect(spec!.series[PLOT_MAX_SERIES - 1]!.values).toHaveLength(PLOT_MAX_POINTS)
    expect(spec!.series.find((s) => s.name === 'series 2')).toBeUndefined()
  })
  it('rejects unusable input', () => {
    expect(parsePlotSpec(null)).toBeNull()
    expect(parsePlotSpec({ type: 'pie', series: [{ name: 'a', values: [1] }] })).toBeNull()
    expect(parsePlotSpec({ type: 'bar', series: [{ name: 'a', values: ['x'] }] })).toBeNull()
  })
})

describe('formatEvalResult / plotFromValue', () => {
  it('prints console lines, the result and a plot note, truncating past the cap', () => {
    expect(formatEvalResult({ ok: true, value: '42', kind: 'number', logs: ['hi'] })).toBe('console:\nhi\n\nresult (number): 42')
    expect(formatEvalResult({ ok: false, value: 'TypeError: x' })).toBe('error: TypeError: x')
    const plot = parsePlotSpec({ type: 'bar', series: [{ name: 'a', values: [1] }] })
    expect(formatEvalResult({ ok: true, value: '{}', kind: 'object', plot })).toContain('(plotted 1 series as a bar chart in the chat)')
    const long = formatEvalResult({ ok: true, value: 'x'.repeat(10_000), kind: 'string' })
    expect(long.length).toBeLessThan(RUN_JS_RESULT_MAX_CHARS + 60)
    expect(long).toContain('…(truncated')
  })
  it('detects a returned { plot } object', () => {
    expect(plotFromValue('{"plot":{"type":"line","series":[{"name":"a","values":[1,2]}]}}')).toMatchObject({ type: 'line' })
    expect(plotFromValue('42')).toBeNull()
    expect(plotFromValue('{"x":1}')).toBeNull()
    expect(plotFromValue('{not json')).toBeNull()
  })
  it('isPendingBrowserTool guards the row contract', () => {
    expect(isPendingBrowserTool({ toolUseId: 't', name: 'run_js', input: { code: '1' }, askedAt: 1 })).toBe(true)
    expect(isPendingBrowserTool({ toolUseId: 't', name: 'probe_url', input: {}, askedAt: 1 })).toBe(false)
    expect(isPendingBrowserTool(null)).toBe(false)
  })
})
