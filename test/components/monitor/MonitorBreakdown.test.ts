import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MonitorBreakdown from '~/components/monitor/MonitorBreakdown.vue'

describe('MonitorBreakdown', () => {
  it('renders a row per item with its primary readout', async () => {
    const wrapper = await mountSuspended(MonitorBreakdown, {
      props: {
        empty: 'Nothing here',
        rows: [
          { id: 'a', title: 'Chart', primary: '12% · 2 KB/s', secondary: 'BTC · Trading', barPct: 12 },
          { id: 'b', title: 'Book', primary: 'parked', tag: 'parked' }
        ]
      }
    })
    const text = wrapper.text()
    expect(text).toContain('Chart')
    expect(text).toContain('12% · 2 KB/s')
    expect(text).toContain('BTC · Trading')
    expect(text).toContain('Book')
    expect(text).toContain('parked')
    expect(wrapper.findAll('li')).toHaveLength(2)
  })

  it('shows the empty copy when there are no rows', async () => {
    const wrapper = await mountSuspended(MonitorBreakdown, {
      props: { rows: [], empty: 'No connector requests this session.' }
    })
    expect(wrapper.text()).toContain('No connector requests this session.')
    expect(wrapper.find('li').exists()).toBe(false)
  })
})
