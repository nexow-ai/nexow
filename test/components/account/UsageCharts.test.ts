import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import UsageCharts from '~/components/account/UsageCharts.vue'
import type { UsageEvent } from '~/account/usageDb'

const DAY_MS = 86_400_000

function event(over: Partial<UsageEvent> & { time: number }): UsageEvent {
  return {
    id: `e-${over.time}-${over.model ?? 'x'}`,
    kind: 'widget',
    mode: 'platform',
    model: 'claude-sonnet-4-6',
    label: 'a widget',
    usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 200, cacheWriteTokens: 100 },
    ...over
  }
}

/** Spread over distinct models so the "by model" list has something to rank. */
function sample(): UsageEvent[] {
  const now = Date.now()
  return [
    event({ time: now, model: 'claude-opus-4-8' }),
    event({ time: now - DAY_MS, model: 'claude-sonnet-4-6' }),
    event({ time: now - 3 * DAY_MS, model: 'claude-haiku-4-5' })
  ]
}

describe('UsageCharts', () => {
  it('renders nothing without events', async () => {
    const wrapper = await mountSuspended(UsageCharts, { props: { events: [] } })
    expect(wrapper.find('.usage-charts').exists()).toBe(false)
  })

  it('plots one column per day of the last fortnight', async () => {
    const wrapper = await mountSuspended(UsageCharts, { props: { events: sample() } })
    expect(wrapper.text()).toContain('Daily spend')
    expect(wrapper.findAll('.usage-charts section:first-child button')).toHaveLength(14)
    // 3 of the 14 days carry spend; the rest are baseline stubs.
    expect(wrapper.findAll('.day-bar')).toHaveLength(3)
    expect(wrapper.findAll('.day-zero')).toHaveLength(11)
  })

  it('swaps the axis for the hovered day readout, and pins it on click', async () => {
    const wrapper = await mountSuspended(UsageCharts, { props: { events: sample() } })
    expect(wrapper.text()).toContain('Today')

    const columns = wrapper.findAll('.usage-charts section:first-child button')
    const yesterday = columns[12]!
    await yesterday.trigger('mouseenter')
    // The readout names the day and its spend; one generation landed there.
    expect(wrapper.text()).toContain('1 generation')

    await yesterday.trigger('mouseleave')
    await yesterday.trigger('blur')
    expect(wrapper.text()).not.toContain('1 generation')

    // Tap pins it — the only way to read a column without a pointer.
    await yesterday.trigger('click')
    expect(yesterday.attributes('aria-pressed')).toBe('true')
    expect(wrapper.text()).toContain('1 generation')
  })

  it('breaks the token mix into input / output / cache with shares', async () => {
    const wrapper = await mountSuspended(UsageCharts, { props: { events: sample() } })
    expect(wrapper.text()).toContain('Token mix')
    // 3 events × (1000 in, 500 out, 300 cache) = 3k / 1.5k / 900 of 5.4k.
    expect(wrapper.text()).toContain('3k')
    expect(wrapper.text()).toContain('56%')
    expect(wrapper.findAll('.mix-seg')).toHaveLength(3)
  })

  it('drops empty mix buckets rather than drawing a zero-width segment', async () => {
    const noCache = sample().map(e => ({
      ...e,
      usage: { ...e.usage, cacheReadTokens: 0, cacheWriteTokens: 0 }
    }))
    const wrapper = await mountSuspended(UsageCharts, { props: { events: noCache } })
    expect(wrapper.findAll('.mix-seg')).toHaveLength(2)
    // The legend still lists Cache, at 0 — the value stays reachable.
    expect(wrapper.text()).toContain('Cache')
  })

  it('ranks models by credits and folds the tail into Other', async () => {
    const now = Date.now()
    const many = [
      event({ time: now, model: 'claude-opus-4-8' }),
      event({ time: now, model: 'claude-fable-5' }),
      event({ time: now, model: 'claude-sonnet-5' }),
      event({ time: now, model: 'claude-sonnet-4-6' }),
      event({ time: now, model: 'claude-haiku-4-5' })
    ]
    const wrapper = await mountSuspended(UsageCharts, { props: { events: many } })
    const rows = wrapper.findAll('.usage-charts section:last-child li')
    expect(rows).toHaveLength(5)
    // Fable is the priciest model, so it leads; the 5th model folds into Other.
    expect(rows[0]!.text()).toContain('fable-5')
    expect(rows[4]!.text()).toContain('Other (1)')
  })

  it('hides the model chart when a single model spent everything', async () => {
    const wrapper = await mountSuspended(UsageCharts, {
      props: { events: [event({ time: Date.now() })] }
    })
    expect(wrapper.text()).not.toContain('By model')
  })
})
