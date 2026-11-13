// The Stats tab's server half: tiles, which charts show, picking a node loads that bucket's
// events, and an event opens to its detail (redacted request, run log on demand, related rows).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import StatsActivity from '~/components/widgets/StatsActivity.vue'
import { STATS_RANGE_CONFIG, gridFromRows } from '~/widgets/stats/activity'
import type { WidgetActivityBucketRow, WidgetActivityEvent } from '~/widgets/stats/activityKinds'

const MIN = 60_000
const SINCE = 1_700_000_000_000 - (1_700_000_000_000 % MIN)

const fake = vi.hoisted(() => ({
  rows: [] as unknown[],
  available: true,
  signedIn: true,
  events: [] as unknown[],
  loadSeries: vi.fn(async () => {}),
  loadEvents: vi.fn(async () => {}),
  loadRunLog: vi.fn(async () => ({ status: 'error', error: 'boom', durationMs: 12, logs: [{ level: 'error', message: 'stack line', time: 1 }] })),
  loadRelated: vi.fn(async () => [] as unknown[]),
  input: null as null | { extraScopes?: () => string[]; onLive?: () => void }
}))

vi.mock('~/composables/widgets/useWidgetActivity', async () => {
  const { ref, shallowRef, computed } = await import('vue')
  const { gridFromRows: grid } = await import('~/widgets/stats/activity')
  return {
    ACTIVITY_PAGE: 40,
    useWidgetActivity: (input: typeof fake.input) => (fake.input = input, {
      scopes: computed(() => ['lin-1', 'w:w1']),
      signedIn: computed(() => fake.signedIn),
      available: ref(fake.available),
      loading: ref(false),
      error: ref(null),
      grid: shallowRef(grid(fake.rows as WidgetActivityBucketRow[], SINCE, MIN, 60)),
      loadSeries: fake.loadSeries,
      events: ref(fake.events),
      eventsLoading: ref(false),
      hasMore: ref(false),
      loadEvents: fake.loadEvents,
      loadMore: vi.fn(),
      loadRunLog: fake.loadRunLog,
      loadRelated: fake.loadRelated
    })
  }
})

function bucketRow(over: Partial<WidgetActivityBucketRow> & { at: number }): WidgetActivityBucketRow {
  const { at, ...rest } = over
  return { bucket: new Date(at).toISOString(), category: 'ai', kind: 'build', n: 1, errors: 0, tokens: 0, credits: 0, ms_sum: 0, ms_max: 0, ...rest }
}

function event(over: Partial<WidgetActivityEvent>): WidgetActivityEvent {
  return {
    id: 'e1', scope: 'lin-1', widget_id: 'w1', lineage_id: 'lin-1', deployment_id: null, invocation_id: null, parent_invocation_id: null,
    category: 'api', kind: 'endpoint', name: 'quotes/latest', status: 'ok', http_status: 200, duration_ms: 42, wa_calls: null,
    model: null, tokens: null, credits: 0, mode: null, caller_id: null, caller_username: 'bob', caller_role: 'token',
    summary: null, details: null, created_at: new Date(SINCE + 5 * MIN).toISOString(),
    ...over
  }
}

async function mount(props: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(StatsActivity, {
    props: {
      widgetId: 'w1',
      lineageId: 'lin-1',
      range: '1h',
      since: SINCE,
      activeIndex: null,
      pinnedIndex: null,
      bucketLabel: (i: number) => `t${i}`,
      ...props
    }
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  fake.rows = []
  fake.available = true
  fake.signedIn = true
  fake.events = []
  fake.loadSeries.mockClear()
  fake.loadEvents.mockClear()
  fake.loadRunLog.mockClear()
  fake.loadRelated.mockClear()
})

describe('WidgetsStatsActivity', () => {
  it('loads the window it is given and sums the tiles', async () => {
    fake.rows = [
      bucketRow({ at: SINCE, credits: 120, tokens: 30_000 }),
      bucketRow({ at: SINCE + MIN, kind: 'backend-agent', credits: 80, tokens: 9000 }),
      bucketRow({ at: SINCE + MIN, category: 'backend', kind: 'job', n: 4, errors: 1, ms_sum: 400 }),
      bucketRow({ at: SINCE + 2 * MIN, category: 'api', kind: 'endpoint', n: 10, errors: 2, ms_sum: 1000 })
    ]
    const wrapper = await mount()
    expect(fake.loadSeries).toHaveBeenCalledWith('1h', SINCE)
    const tile = (k: string) => wrapper.find(`[data-tile="${k}"]`).text()
    expect(tile('credits')).toContain('200')
    expect(tile('tokens')).toContain('39')
    expect(tile('backend')).toContain('4')
    expect(tile('backend')).toContain('1 failed')
    expect(tile('api')).toContain('10')
    expect(tile('api')).toContain('2 failed')
  })

  it('always shows spend; backend and API charts only for a widget that can have that traffic, or has some', async () => {
    let wrapper = await mount()
    expect(wrapper.find('[data-chart="spend"]').exists()).toBe(true)
    expect(wrapper.find('[data-chart="backend"]').exists()).toBe(false)
    expect(wrapper.find('[data-chart="api"]').exists()).toBe(false)

    wrapper = await mount({ isApp: true, hasApi: true })
    expect(wrapper.find('[data-chart="backend"]').exists()).toBe(true)
    expect(wrapper.find('[data-chart="api"]').exists()).toBe(true)

    fake.rows = [bucketRow({ at: SINCE, category: 'api', kind: 'feed', n: 3 })]
    wrapper = await mount()
    expect(wrapper.find('[data-chart="api"]').exists()).toBe(true)
  })

  it('lists the whole range, then exactly the picked bucket', async () => {
    const { bucketMs, buckets } = STATS_RANGE_CONFIG['1h']
    const wrapper = await mount()
    expect(fake.loadEvents).toHaveBeenLastCalledWith(SINCE, SINCE + bucketMs * buckets, null)
    await wrapper.setProps({ pinnedIndex: 5 })
    await flushPromises()
    expect(fake.loadEvents).toHaveBeenLastCalledWith(SINCE + 5 * MIN, SINCE + 6 * MIN, null)
    expect(wrapper.text()).toContain('Events at t5')
  })

  it('narrows the list by category', async () => {
    const wrapper = await mount()
    const chip = wrapper.findAll('button.chip').find((b) => b.text() === 'Backend')!
    await chip.trigger('click')
    await flushPromises()
    expect(fake.loadEvents).toHaveBeenLastCalledWith(expect.any(Number), expect.any(Number), 'backend')
  })

  it('opens an event to its redacted request, its console tail and, on demand, the full run log', async () => {
    fake.events = [event({
      category: 'backend',
      kind: 'call',
      status: 'error',
      invocation_id: '33333333-3333-4333-8333-333333333333',
      details: {
        method: 'POST',
        input: { symbol: 'BTC', apiKey: '[redacted]' },
        logCount: 30,
        logTail: [{ level: 'log', message: 'fetching BTC', time: 1 }],
        error: 'upstream 502'
      }
    })]
    const wrapper = await mount()
    await wrapper.find('[data-event="e1"] button').trigger('click')
    await flushPromises()
    const detail = wrapper.find('[data-testid="activity-detail"]')
    expect(detail.exists()).toBe(true)
    expect(detail.text()).toContain('upstream 502')
    expect(wrapper.find('[data-testid="activity-request"]').text()).toContain('"apiKey": "[redacted]"')
    expect(detail.text()).toContain('fetching BTC')
    expect(detail.text()).toContain('last 1 of 30')
    expect(fake.loadRelated).toHaveBeenCalled()

    const runButton = detail.findAll('button').find((b) => b.text().includes('full run log'))!
    await runButton.trigger('click')
    await flushPromises()
    expect(fake.loadRunLog).toHaveBeenCalledWith('33333333-3333-4333-8333-333333333333')
    expect(wrapper.find('[data-testid="activity-detail"]').text()).toContain('stack line')
  })

  it('shows an AI event\'s tokens, credits and who paid', async () => {
    fake.events = [event({
      category: 'ai', kind: 'backend-agent', name: null, http_status: null, duration_ms: null,
      model: 'claude-sonnet-5-5', credits: 84, mode: 'platform',
      tokens: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
      details: { rounds: 3, maxRounds: 8, tools: ['fetch_price', 'emit_signal'] }
    })]
    const wrapper = await mount()
    expect(wrapper.find('[data-event="e1"]').text()).toContain('84 cr')
    await wrapper.find('[data-event="e1"] button').trigger('click')
    const text = wrapper.find('[data-testid="activity-detail"]').text()
    expect(text).toContain('claude-sonnet-5-5')
    expect(text).toContain('3 / 8')
    expect(text).toContain('fetch_price, emit_signal')
    expect(text).toContain('Credits')
  })

  it('says honestly when the server half is not there yet', async () => {
    fake.available = false
    let wrapper = await mount()
    expect(wrapper.find('[data-testid="activity-unavailable"]').text()).toContain("isn't available on this server")
    fake.signedIn = false
    wrapper = await mount()
    expect(wrapper.find('[data-testid="activity-unavailable"]').text()).toContain('Sign in')
  })

  it('asks for a PC widget\'s machine time under its vm key', async () => {
    await mount({ vmKey: 'abc' })
    expect(fake.input?.extraScopes?.()).toEqual(['vm:abc'])
    await mount()
    expect(fake.input?.extraScopes?.()).toEqual([])
  })

  it('shows the network chart once the widget made data calls, and a PC in the spend chart', async () => {
    let wrapper = await mount()
    expect(wrapper.find('[data-chart="network"]').exists()).toBe(false)
    fake.rows = [
      bucketRow({ at: SINCE, category: 'network', kind: 'data', n: 6, errors: 1 }),
      bucketRow({ at: SINCE, category: 'compute', kind: 'vm-run', credits: 40 })
    ]
    wrapper = await mount({ vmKey: 'abc' })
    expect(wrapper.find('[data-chart="network"]').exists()).toBe(true)
    expect(wrapper.find('[data-tile="network"]').text()).toContain('6')
    expect(wrapper.find('[data-tile="network"]').text()).toContain('1 failed')
    expect(wrapper.find('[data-tile="credits"]').text()).toContain('40 on the PC')
    expect(wrapper.find('[data-chart="spend"]').text()).toContain('PC')
  })

  it('refetches the totals and the list when a new row arrives live', async () => {
    await mount()
    fake.loadSeries.mockClear()
    fake.loadEvents.mockClear()
    fake.input?.onLive?.()
    expect(fake.loadSeries).toHaveBeenCalledTimes(1)
    expect(fake.loadEvents).toHaveBeenCalledTimes(1)
  })
})

// gridFromRows is imported for the mock's sake; keep the import used.
void gridFromRows
