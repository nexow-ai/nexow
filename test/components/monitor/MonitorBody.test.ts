// Monitor panel body: section chrome, empty breakdown, inventory counts.
// The live sampler and per-widget probes are covered by appStats / useWidgetStats
// tests; this asserts the panel actually *shows* the new structure.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import MonitorBody from '~/components/monitor/MonitorBody.vue'
import { useWidgetStats } from '~/composables/widgets/useWidgetStats'
import { recordConnectorCall, resetConnectorStats } from '~/monitor/connectorStats'
import type { WidgetPerfProbe } from '~/widgets/stats/types'

const { dash, conns, usage } = vi.hoisted(() => ({
  dash: {
    workspaces: [
      {
        id: 'ws1',
        name: 'Trading',
        dashboards: [
          {
            id: 's1',
            name: 'BTC',
            widgets: [
              { id: 'w1', title: 'Chart' },
              { id: 'w2', title: 'Book' }
            ]
          }
        ]
      }
    ]
  },
  conns: { value: {} as Record<string, { id: string; venueId: string; label: string; status: string }> },
  usage: { value: {} as Record<string, { venueId: string }[]> }
}))

mockNuxtImport('useDashboards', () => () => ({
  workspaces: ref(dash.workspaces)
}))
mockNuxtImport('useConnections', () => () => ({
  connections: conns
}))
mockNuxtImport('useWidgetConnections', () => () => ({
  usage,
  usageFor: (id: string) => usage.value[id] ?? [],
  record: vi.fn(),
  hydrateFor: async () => {},
  clear: vi.fn()
}))

function probe(over: Partial<WidgetPerfProbe> = {}): WidgetPerfProbe {
  return {
    winMs: 1000, rafMs: 100, rafFrames: 60, rafMaxMs: 12, loopLagMs: 2,
    heapBytes: null, domNodes: 40, stateBytes: 128, resCount: 0, resMs: 0,
    netReqs: 1, netInBytes: 512, netOutBytes: 32, netLatMs: 25, paused: false,
    ...over
  }
}

async function mount() {
  return mountSuspended(MonitorBody)
}

beforeEach(async () => {
  resetConnectorStats()
  conns.value = {}
  usage.value = {}
  await useWidgetStats().clearHistory('w1')
  await useWidgetStats().clearHistory('w2')
})

describe('MonitorBody', () => {
  it('renders application, performance, inventory, breakdown, and system sections', async () => {
    const wrapper = await mount()
    const text = wrapper.text()
    expect(text).toContain('Application')
    expect(text).toContain('Main thread')
    expect(text).toContain('Performance')
    expect(text).toContain('CPU p95')
    expect(text).toContain('1 workspaces')
    expect(text).toContain('1 screens')
    expect(text).toContain('2 widgets')
    expect(text).toContain('Breakdown')
    expect(text).toContain('Connectors')
    expect(text).toContain('System')
    expect(text).toContain('Session uptime')
  })

  it('explains metrics with info buttons rather than title-only hints', async () => {
    const wrapper = await mount()
    const hints = wrapper.findAll('button[aria-label]')
    expect(hints.length).toBeGreaterThan(4)
    expect(hints.some((b) => (b.attributes('aria-label') ?? '').includes('main-thread'))).toBe(true)
  })

  it('lists a running widget in the Widgets tab', async () => {
    useWidgetStats().recordProbe('w1', probe())
    const wrapper = await mount()
    // Default tab is Connectors; switch to Widgets.
    const tabs = wrapper.findAll('button')
    const widgetsTab = tabs.find((b) => b.text() === 'Widgets')
    expect(widgetsTab).toBeTruthy()
    await widgetsTab!.trigger('click')
    expect(wrapper.text()).toContain('Chart')
    expect(wrapper.text()).toContain('10%')
  })

  it('shows live connector traffic in the Connectors tab', async () => {
    recordConnectorCall({
      at: Date.now(),
      venueId: 'binance',
      widgetId: 'w1',
      method: 'history',
      ok: true,
      latMs: 42,
      inBytes: 2048,
      outBytes: 64
    })
    const wrapper = await mount()
    expect(wrapper.text()).toMatch(/binance/i)
    expect(wrapper.text()).toContain('1 reqs')
  })

  it('falls back to an empty connectors state when nothing has fetched', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('No connector requests this session')
  })
})
