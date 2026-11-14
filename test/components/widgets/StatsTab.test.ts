import { describe, it, expect, vi, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import StatsTab from '~/components/widgets/StatsTab.vue'
import { useWidgetStats } from '~/composables/widgets/useWidgetStats'
import { appendStatsRollups } from '~/widgets/db/statsDb'
import type { WidgetPerfProbe, WidgetStatsRollup } from '~/widgets/stats/types'

// The tab loads the ACTIVE version itself (the canvas iframe is unmounted while
// the editor is open) — controllable here without seeding widget records in IDB.
const codeState = vi.hoisted(() => ({ code: 'export function render(){}' }))
vi.mock('~/composables/widgets/useWidgetCode', async () => {
  const { computed, ref } = await import('vue')
  return {
    useWidgetCode: () => ({
      activeCode: computed(() => codeState.code),
      activeFiles: computed(() => []),
      activeVersionId: ref(null),
      loadCode: async () => null
    })
  }
})

// The real Runtime boots a sandbox iframe + bridge; here only the mount contract
// matters — live-cadence sampling for this widget, log continuity upward.
const stubs = {
  // The server half has its own test (StatsActivity.test.ts); here only what StatsTab hands it.
  WidgetsStatsActivity: {
    props: ['widgetId', 'lineageId', 'isApp', 'hasApi', 'range', 'since', 'activeIndex', 'pinnedIndex', 'bucketLabel'],
    emits: ['hover', 'pin'],
    template: '<div class="activity-stub" :data-lineage="lineageId" :data-range="range" :data-app="String(isApp)" :data-pinned="String(pinnedIndex)">'
      + '<button class="pin-3" @click="$emit(\'pin\', 3)">pin</button></div>'
  },
  WidgetsRuntime: {
    props: ['code', 'files', 'widgetId', 'title', 'stats'],
    emits: ['log'],
    template: '<div class="runtime-stub" :data-stats="stats" :data-widget="widgetId">'
      + '<button class="emit-log" @click="$emit(\'log\', { level: \'log\', message: \'hi\', time: 1 })">log</button>'
      + '</div>'
  }
}

function probe(over: Partial<WidgetPerfProbe> = {}): WidgetPerfProbe {
  return {
    winMs: 1000, rafMs: 250, rafFrames: 60, rafMaxMs: 12, loopLagMs: 2,
    heapBytes: 50_000_000, domNodes: 120, stateBytes: 256, resCount: 1, resMs: 20,
    netReqs: 2, netInBytes: 2048, netOutBytes: 128, netLatMs: 45, paused: false,
    ...over
  }
}

function rollup(widgetId: string, ts: number): WidgetStatsRollup {
  return {
    id: `${widgetId}:${ts}`, widgetId, ts, n: 12,
    cpuAvg: 25, cpuMax: 40, fpsAvg: 60, frameMaxMs: 12,
    heapAvg: 50_000_000, heapMax: 60_000_000, domAvg: 120, domMax: 130,
    stateBytes: 256, netReqs: 4, netInBytes: 4096, netOutBytes: 512,
    netLatAvg: 45, pausedPct: 0
  }
}

async function mount(widgetId = 'w1', extra: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(StatsTab, {
    props: { widgetId, widgetTitle: 'Widget 1', ...extra },
    global: { stubs }
  })
  // onMounted chains loadCode → retention sweep → history read, several IDB
  // macrotasks deep — one flush is not reliably enough.
  await flushPromises()
  await flushPromises()
  return wrapper
}

afterEach(async () => {
  codeState.code = 'export function render(){}'
  await useWidgetStats().clearHistory('w1')
})

describe('WidgetsStatsTab', () => {
  it('runs the widget as a live preview sampling at the live cadence', async () => {
    const wrapper = await mount()
    const runtime = wrapper.find('.runtime-stub')
    expect(runtime.exists()).toBe(true)
    expect(runtime.attributes('data-stats')).toBe('live')
    expect(runtime.attributes('data-widget')).toBe('w1')
  })

  it('shows the not-running empty state when the widget has no build', async () => {
    codeState.code = ''
    const wrapper = await mount()
    expect(wrapper.find('.runtime-stub').exists()).toBe(false)
    expect(wrapper.text()).toContain('Nothing to watch yet')
  })

  it('forwards preview console output as its log emit', async () => {
    const wrapper = await mount()
    await wrapper.find('.emit-log').trigger('click')
    expect(wrapper.emitted('log')).toEqual([[{ level: 'log', message: 'hi', time: 1 }]])
  })

  it('reads the latest live sample into the metric tiles', async () => {
    useWidgetStats().recordProbe('w1', probe())
    const wrapper = await mount()
    const text = wrapper.text()
    expect(text).toContain('25%') // 250ms of frame work in a 1000ms window
    expect(text).toContain('47.7 MB') // 50_000_000 bytes of heap
    expect(text).toContain('2.1 KB/s') // (2048+128) bytes over 1s
  })

  it('shows the history empty state until rollups exist, then three interactive charts', async () => {
    const empty = await mount()
    expect(empty.text()).toContain('No history yet')
    expect(empty.findAll('svg[tabindex="0"]')).toHaveLength(0)

    await appendStatsRollups([rollup('w1', Date.now() - 5 * 60_000)])
    const wrapper = await mount()
    expect(wrapper.text()).not.toContain('No history yet')
    expect(wrapper.findAll('svg[tabindex="0"]')).toHaveLength(3)
  })

  it('pins a bucket from the keyboard and reads it out', async () => {
    await appendStatsRollups([rollup('w1', Date.now() - 5 * 60_000)])
    const wrapper = await mount()
    await vi.waitFor(() => {
      expect(wrapper.find('[aria-live="polite"]').exists()).toBe(true)
    })

    const readout = () => wrapper.find('[aria-live="polite"]').text()
    expect(readout()).not.toContain('25%')

    await wrapper.find('svg[tabindex="0"]').trigger('keydown', { key: 'ArrowLeft' })
    expect(readout()).toContain('CPU')
  })

  it('hands the activity section the widget, its lineage and the shared range', async () => {
    const wrapper = await mount('w1', { lineageId: 'lin-9', isApp: true, hasApi: false })
    const stub = wrapper.find('.activity-stub')
    expect(stub.exists()).toBe(true)
    expect(stub.attributes('data-lineage')).toBe('lin-9')
    expect(stub.attributes('data-range')).toBe('1h')
    expect(stub.attributes('data-app')).toBe('true')
  })

  it('offers 30d and 6mo, where the 7-day runtime history steps aside with a note', async () => {
    const wrapper = await mount()
    const text = wrapper.text()
    expect(text).toContain('30d')
    expect(text).toContain('6mo')
    expect(wrapper.find('[data-testid="runtime-range-note"]').exists()).toBe(false)
    const option = wrapper.findAll('button').find((b) => b.text() === '30d')!
    await option.trigger('click')
    expect(wrapper.find('.activity-stub').attributes('data-range')).toBe('30d')
    expect(wrapper.find('[data-testid="runtime-range-note"]').exists()).toBe(true)
  })

  it('shares the pinned bucket the activity section picks', async () => {
    const wrapper = await mount()
    await wrapper.find('.pin-3').trigger('click')
    expect(wrapper.find('.activity-stub').attributes('data-pinned')).toBe('3')
  })
})
