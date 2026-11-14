import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ActivityChart from '~/components/widgets/ActivityChart.vue'

const SERIES = [
  { key: 'build', label: 'Build', color: '#2b7fff', values: [0, 4, 0, 2] },
  { key: 'agents', label: 'Agents', color: '#8e51ff', values: [0, 0, 0, 7] }
]

async function mount(over: Record<string, unknown> = {}) {
  return mountSuspended(ActivityChart, {
    props: {
      series: SERIES,
      ariaLabel: 'Credits spent per period',
      format: (v: number) => `${v} cr`,
      bucketLabel: (i: number) => `t${i}`,
      ...over
    }
  })
}

describe('WidgetsActivityChart', () => {
  it('draws a node only where a series has events, and a legend naming every series', async () => {
    const wrapper = await mount()
    const nodes = (key: string) => wrapper.findAll(`g[data-series="${key}"] circle`).map((c) => c.attributes('data-bucket'))
    expect(nodes('build')).toEqual(['1', '3'])
    expect(nodes('agents')).toEqual(['3'])
    expect(wrapper.text()).toContain('Build')
    expect(wrapper.text()).toContain('Agents')
  })

  it('rings the nodes of a bucket where something failed', async () => {
    const wrapper = await mount({ errorBuckets: [false, false, false, true] })
    const failed = wrapper.findAll('circle.node--failed').map((c) => c.attributes('data-bucket'))
    expect(failed).toEqual(['3', '3'])
  })

  it('shows every series and the extra rows for the active bucket', async () => {
    const wrapper = await mount({
      activeIndex: 3,
      extraRows: (i: number) => [{ label: 'tokens', value: `${i * 1000}` }]
    })
    const tip = wrapper.find('.activity-tip')
    expect(tip.exists()).toBe(true)
    expect(tip.text()).toContain('t3')
    expect(tip.text()).toContain('2 cr')
    expect(tip.text()).toContain('7 cr')
    expect(tip.text()).toContain('3000')
  })

  it('picks a bucket from the keyboard: arrows step, Enter picks, Escape lets go', async () => {
    const wrapper = await mount({ pinnedIndex: 2 })
    const svg = wrapper.find('svg')
    expect(svg.attributes('tabindex')).toBe('0')
    await svg.trigger('keydown', { key: 'ArrowLeft' })
    await svg.trigger('keydown', { key: 'ArrowRight' })
    await svg.trigger('keydown', { key: 'Enter' })
    await svg.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('pin')).toEqual([[1], [3], [2], [null]])
  })

  it('keeps a table view of the non-empty buckets for screen readers', async () => {
    const wrapper = await mount()
    const rows = wrapper.findAll('table tbody tr')
    expect(rows.map((r) => r.find('th').text())).toEqual(['t1', 't3'])
    expect(rows[1]!.text()).toContain('7 cr')
  })
})
