import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MonitorPerfTiles from '~/components/monitor/MonitorPerfTiles.vue'

describe('MonitorPerfTiles', () => {
  it('renders each tile label, value, and warning state', async () => {
    const wrapper = await mountSuspended(MonitorPerfTiles, {
      props: {
        tiles: [
          { id: 'cpu', label: 'CPU avg', hint: 'Mean load', value: '12%' },
          { id: 'hitches', label: 'Hitches', hint: 'Dropped frames', value: '3', warn: true, sub: 'last 2 min' }
        ]
      }
    })
    const text = wrapper.text()
    expect(text).toContain('CPU avg')
    expect(text).toContain('12%')
    expect(text).toContain('Hitches')
    expect(text).toContain('3')
    expect(text).toContain('last 2 min')
    expect(wrapper.get('[aria-label="Hitches: 3"]').classes().join(' ')).toContain('text-error')
  })
})
