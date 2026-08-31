import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import StatsChart from '~/components/widgets/StatsChart.vue'

async function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(StatsChart, {
    props: {
      values: [0, 25, 50, 100],
      max: 100,
      color: '#e17100',
      ariaLabel: 'CPU usage over time',
      ...props
    }
  })
}

describe('WidgetsStatsChart', () => {
  it('renders an area + line path in the stretched 0-100 space with an aria label', async () => {
    const wrapper = await mount()
    const svg = wrapper.find('svg')
    expect(svg.attributes('viewBox')).toBe('0 0 100 100')
    expect(svg.attributes('preserveAspectRatio')).toBe('none')
    expect(svg.attributes('role')).toBe('img')
    expect(svg.attributes('aria-label')).toBe('CPU usage over time')

    const paths = wrapper.findAll('path')
    expect(paths).toHaveLength(2)
    expect(paths[0]!.attributes('d')).toContain('Z') // the closed area
    expect(paths[1]!.attributes('d')).toMatch(/^M/) // the stroke
    // The line wears the series color (via style — SVG presentation attributes
    // can't resolve var()); the fill references the local gradient.
    expect(paths[1]!.attributes('style')).toMatch(/stroke/)
    expect(paths[0]!.attributes('fill')).toMatch(/^url\(#/)
  })

  it('draws the guideline only when a bucket is active', async () => {
    const wrapper = await mount()
    expect(wrapper.find('line').exists()).toBe(false)

    await wrapper.setProps({ activeIndex: 2 })
    const guide = wrapper.find('line')
    expect(guide.exists()).toBe(true)
    // Index 2 of 4 points: 2/3 of the way across.
    expect(Number(guide.attributes('x1'))).toBeCloseTo((2 / 3) * 100)
  })

  it('is focusable and steps the pin with arrow keys only when interactive', async () => {
    const passive = await mount()
    expect(passive.find('svg').attributes('tabindex')).toBeUndefined()
    await passive.find('svg').trigger('keydown', { key: 'ArrowLeft' })
    expect(passive.emitted('pin')).toBeUndefined()

    const wrapper = await mount({ interactive: true, activeIndex: 2 })
    expect(wrapper.find('svg').attributes('tabindex')).toBe('0')
    await wrapper.find('svg').trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.emitted('pin')).toEqual([[1]])
    await wrapper.find('svg').trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('pin')!.at(-1)).toEqual([3])
  })

  it('clamps keyboard stepping at the ends and starts from the newest bucket', async () => {
    const wrapper = await mount({ interactive: true, activeIndex: 0 })
    await wrapper.find('svg').trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.emitted('pin')).toEqual([[0]])

    // No active bucket yet: stepping starts from the last (newest) point.
    const fresh = await mount({ interactive: true })
    await fresh.find('svg').trigger('keydown', { key: 'ArrowRight' })
    expect(fresh.emitted('pin')).toEqual([[3]])
  })
})
