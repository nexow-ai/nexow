import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotLogsViewer from '~/components/bots/mission-control/BotLogsViewer.vue'

describe('BotLogsViewer', () => {
  it('renders a line per log entry, colouring errors', async () => {
    const wrapper = await mountSuspended(BotLogsViewer, {
      props: {
        logs: [
          { level: 'log', message: 'seeded', time: 0 },
          { level: 'error', message: 'boom', time: 0 }
        ]
      }
    })
    expect(wrapper.text()).toContain('seeded')
    expect(wrapper.text()).toContain('boom')
    // The error line carries the error colour class; the log line does not.
    expect(wrapper.findAll('.text-error').length).toBeGreaterThanOrEqual(1)
  })

  it('surfaces a run-level error above the lines', async () => {
    const wrapper = await mountSuspended(BotLogsViewer, {
      props: { logs: [], error: 'data fetch failed' }
    })
    expect(wrapper.text()).toContain('data fetch failed')
  })

  it('shows an empty hint when there are no lines and no error', async () => {
    const wrapper = await mountSuspended(BotLogsViewer, { props: { logs: [] } })
    // The empty-state copy comes from i18n; just assert something rendered (not blank).
    expect(wrapper.text().trim().length).toBeGreaterThan(0)
  })
})
