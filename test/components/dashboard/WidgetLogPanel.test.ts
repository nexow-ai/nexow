import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetLogPanel from '~/components/dashboard/WidgetLogPanel.vue'
import type { WidgetLogEntry } from '~/utils/widgetDb'

function entry(over: Partial<WidgetLogEntry> = {}): WidgetLogEntry {
  return {
    level: over.level ?? 'log',
    message: over.message ?? 'a message',
    time: over.time ?? 1_700_000_000_000
  }
}

const entries: WidgetLogEntry[] = [
  entry({ level: 'log', message: 'hello log' }),
  entry({ level: 'warn', message: 'careful warn' }),
  entry({ level: 'error', message: 'boom error' })
]

describe('WidgetLogPanel', () => {
  it('renders a line per entry with its message', async () => {
    const wrapper = await mountSuspended(WidgetLogPanel, { props: { entries } })
    const lines = wrapper.findAll('pre')
    expect(lines).toHaveLength(3)
    expect(wrapper.text()).toContain('hello log')
    expect(wrapper.text()).toContain('careful warn')
    expect(wrapper.text()).toContain('boom error')
  })

  it('filtering to error shows only error entries', async () => {
    const wrapper = await mountSuspended(WidgetLogPanel, { props: { entries } })
    // The SegmentedControl renders one button per level filter; index 1 is "Errors".
    const filterButtons = wrapper.findAll('button')
    // Find the "Errors" filter button by its label text.
    const errorsBtn = filterButtons.find((b) => b.text().includes('Errors'))
    expect(errorsBtn).toBeTruthy()
    await errorsBtn!.trigger('click')

    const lines = wrapper.findAll('pre')
    expect(lines).toHaveLength(1)
    expect(wrapper.text()).toContain('boom error')
    expect(wrapper.text()).not.toContain('hello log')
  })

  it('clicking clear emits clear', async () => {
    const wrapper = await mountSuspended(WidgetLogPanel, { props: { entries } })
    const clearBtn = wrapper.find('button[aria-label="Clear logs"]')
    expect(clearBtn.exists()).toBe(true)
    await clearBtn.trigger('click')
    expect(wrapper.emitted('clear')).toBeTruthy()
  })

  it('shows the empty-state text when there are no entries', async () => {
    const wrapper = await mountSuspended(WidgetLogPanel, { props: { entries: [] } })
    expect(wrapper.text()).toContain('No logs yet.')
    expect(wrapper.findAll('pre')).toHaveLength(0)
  })
})
