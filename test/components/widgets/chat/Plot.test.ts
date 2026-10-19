import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatPlot from '~/components/widgets/chat/Plot.vue'

const mount = (spec: any) => mountSuspended(WidgetsChatPlot, { props: { spec } })

describe('WidgetsChatPlot', () => {
  it('draws one path per series, a legend only for two or more, and skips NaN points', async () => {
    const one = await mount({ type: 'line', series: [{ name: 'a', values: [1, 2, Number.NaN, 4] }] })
    expect(one.findAll('.wc-plot-line')).toHaveLength(1)
    expect(one.find('.wc-plot-legend').exists()).toBe(false)
    // The NaN splits the line into two segments: two M commands, no L through the gap.
    expect((one.find('.wc-plot-line').attributes('d')!.match(/M/g) ?? []).length).toBe(2)

    const two = await mount({ type: 'area', title: 'T', unit: '°C', series: [{ name: 'a', values: [1, 2] }, { name: 'b', values: [2, 1] }] })
    expect(two.findAll('.wc-plot-line')).toHaveLength(2)
    expect(two.findAll('.wc-plot-area')).toHaveLength(2)
    expect(two.findAll('.wc-plot-legend-item').map((l) => l.text())).toEqual(['a', 'b'])
    expect(two.find('.wc-plot-title').text()).toContain('T')
    expect(two.find('.wc-plot-unit').text()).toBe('°C')
  })

  it('bars and scatter use their own marks, with a fixed series colour order', async () => {
    const bars = await mount({ type: 'bar', series: [{ name: 'a', values: [3, -1] }, { name: 'b', values: [2, 2] }] })
    expect(bars.findAll('.wc-plot-bar')).toHaveLength(4)
    expect(bars.findAll('.wc-plot-series').map((g) => g.attributes('style'))).toEqual(['--s: var(--wc-plot-0);', '--s: var(--wc-plot-1);'])
    const dots = await mount({ type: 'scatter', series: [{ name: 'a', values: [1, Number.NaN, 3] }] })
    expect(dots.findAll('.wc-plot-dot')).toHaveLength(2)
    expect(Number(dots.find('.wc-plot-dot').attributes('r'))).toBeGreaterThanOrEqual(4)
  })

  // The chart from a real run_js turn (squares of 1..8) once read -2.8 · 20.7 · 44.3 · 67.8
  // with x labels 1 2 4 5 7 8.
  it('labels the y axis on round steps and every x point that fits', async () => {
    const w = await mount({ type: 'line', title: 'Squares', series: [{ name: 'n²', values: [1, 4, 9, 16, 25, 36, 49, 64] }] })
    expect(w.findAll('.wc-plot-ylabel').map((l) => l.text())).toEqual(['0', '20', '40', '60', '80'])
    expect(w.findAll('.wc-plot-xlabel').map((l) => l.text())).toEqual(['1', '2', '3', '4', '5', '6', '7', '8'])
    const small = await mount({ type: 'bar', series: [{ name: 'r', values: [0.1, 0.35, 0.6] }] })
    expect(small.findAll('.wc-plot-ylabel').map((l) => l.text())).toEqual(['0.0', '0.2', '0.4', '0.6'])
    const long = await mount({ type: 'line', x: Array.from({ length: 60 }, (_, i) => `2026-10-${String((i % 28) + 1).padStart(2, '0')}`), series: [{ name: 'p', values: Array.from({ length: 60 }, (_, i) => i) }] })
    const xs = long.findAll('.wc-plot-xlabel')
    expect(xs.length).toBeLessThan(60)
    const gaps = xs.slice(1).map((t, k) => Number(t.attributes('x')) - Number(xs[k]!.attributes('x')))
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(0.5)
  })

  it('draws a recessive grid with y labels and shows the nearest value on hover', async () => {
    const w = await mount({ type: 'line', x: ['Mon', 'Tue', 'Wed'], unit: 'kg', series: [{ name: 'a', values: [10, 20, 30] }] })
    // Round ticks covering the data, never the data range cut in thirds.
    expect(w.findAll('.wc-plot-ylabel').map((l) => l.text())).toEqual(['10', '15', '20', '25', '30'])
    expect(w.findAll('.wc-plot-grid line')).toHaveLength(5)
    const svg = w.find('svg')
    ;(svg.element as SVGSVGElement).getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 220 } as DOMRect)
    await svg.trigger('mousemove', { clientX: 630, clientY: 50 })
    expect(w.find('.wc-plot-tooltip').exists()).toBe(true)
    expect(w.find('.wc-plot-tooltip-x').text()).toBe('Wed')
    expect(w.find('.wc-plot-tooltip-value').text()).toBe('30.0 kg')
    expect(w.find('.wc-plot-crosshair').exists()).toBe(true)
    await svg.trigger('mouseleave')
    expect(w.find('.wc-plot-tooltip').exists()).toBe(false)
  })
})
