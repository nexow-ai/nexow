// The phone home screen widget, drawn on the web: each template shows what the
// iPhone can draw, at the size asked; missing data has an explicit readiness state.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import HomeWidgetPreview from '~/components/native/HomeWidgetPreview.vue'
import type { Glance } from '~/native/glanceContract'

enableAutoUnmount(afterEach)
afterEach(() => vi.restoreAllMocks())

const now = Date.UTC(2026, 10, 12, 9)
const at = now - 3 * 60_000

describe('HomeWidgetPreview', () => {
  it('draws a metric with its change, at the small size', async () => {
    const glance = { v: 1, template: 'metric', title: 'Bitcoin', value: '91,240', unit: 'USD', delta: { text: '+2.4%', trend: 'up' }, updatedAt: at } as Glance
    const w = await mountSuspended(HomeWidgetPreview, { props: { title: 'BTC', size: 'small', dark: false, glance, now } })
    expect(w.text()).toContain('Bitcoin')
    expect(w.text()).toContain('91,240')
    expect(w.text()).toContain('+2.4%')
    expect(w.attributes('style')).toContain('width: 158px')
  })

  it('keeps the rows a size fits and says when the data is old', async () => {
    const glance = {
      v: 1, template: 'list', updatedAt: at, staleAfter: 60,
      items: ['a', 'b', 'c', 'd', 'e'].map((label) => ({ label }))
    } as Glance
    const w = await mountSuspended(HomeWidgetPreview, { props: { title: 'Tasks', size: 'small', dark: true, glance, now } })
    expect(w.findAll('li')).toHaveLength(4)
    expect(w.text()).toContain('Updated 3 min ago')
  })

  it('counts down and shows a progress as value/goal', async () => {
    const countdown = { v: 1, template: 'countdown', target: now + 25 * 86_400_000, label: 'Race day', updatedAt: at } as Glance
    const c = await mountSuspended(HomeWidgetPreview, { props: { title: 'Leysin', size: 'medium', dark: false, glance: countdown, now } })
    expect(c.text()).toContain('25 d')
    const progress = { v: 1, template: 'progress', value: 6, goal: 8, updatedAt: at } as Glance
    const p = await mountSuspended(HomeWidgetPreview, { props: { title: 'Water', size: 'large', dark: false, glance: progress, now } })
    expect(p.text()).toContain('6/8')
  })

  it('with no glance, shows the title and a readiness state without an image', async () => {
    const w = await mountSuspended(HomeWidgetPreview, { props: { title: 'Day Planner', size: 'medium', dark: false, glance: null } })
    expect(w.text()).toContain('Day Planner')
    // A screenshot cannot represent a native summary the widget has not published.
    expect(w.text()).toContain('Native data not ready')
    expect(w.find('img').exists()).toBe(false)
  })

  it('updates the age while open and releases its clock when closed', async () => {
    const date = vi.spyOn(Date, 'now').mockReturnValue(now)
    const intervals = vi.spyOn(globalThis, 'setInterval')
    const cleared = vi.spyOn(globalThis, 'clearInterval')
    const glance = { v: 1, template: 'metric', value: '42', updatedAt: now, staleAfter: 60 } as Glance
    const w = await mountSuspended(HomeWidgetPreview, { props: { title: 'Metric', size: 'small', dark: false, glance } })
    const index = intervals.mock.calls.map(([, delay]) => delay).lastIndexOf(60_000)
    expect(index).toBeGreaterThanOrEqual(0)
    expect(w.text()).not.toContain('Updated 2 min ago')
    date.mockReturnValue(now + 120_000)
    const tick = intervals.mock.calls[index]![0] as () => void
    tick()
    await flushPromises()
    expect(w.text()).toContain('Updated 2 min ago')
    w.unmount()
    expect(cleared).toHaveBeenCalledWith(intervals.mock.results[index]!.value)
  })
})
