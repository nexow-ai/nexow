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

  it('draws a recessive grid with y labels and shows the nearest value on hover', async () => {
    const w = await mount({ type: 'line', x: ['Mon', 'Tue', 'Wed'], unit: 'kg', series: [{ name: 'a', values: [10, 20, 30] }] })
    expect(w.findAll('.wc-plot-grid line')).toHaveLength(4)
    expect(w.findAll('.wc-plot-ylabel').length).toBe(4)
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
