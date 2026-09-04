import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MonitorHint from '~/components/monitor/MonitorHint.vue'

describe('MonitorHint', () => {
  it('exposes the explanation as an accessible label', async () => {
    const wrapper = await mountSuspended(MonitorHint, {
      props: { text: 'Estimated main-thread load.' }
    })
    expect(wrapper.get('button').attributes('aria-label')).toBe('Estimated main-thread load.')
  })
})
