<script setup lang="ts">
// Settings → Performance → Overview (the old Monitor panel's body) — one scroller of sections:
//
//   Application — live cards (main-thread load, memory, network) over 2-minute
//     sparklines, sampled at 1s by useAppStats while this body is mounted.
//   Performance — averages and tails from the same samples, plus boot timings.
//   Dashboard — inventory counts, then a tabbed breakdown by connectors,
//     widgets, screens, and workspaces.
//   System — storage, device, connection and session readouts.
//
// Charts reuse WidgetsStatsChart and the chartMath formatters; series hues are
// the same fixed, dataviz-validated hexes as the Stats tab (NOT the user's
// accent — see the NoticesTab doctrine), so App CPU here and widget CPU there
// wear the same color for the same meaning.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { niceMax, formatBytes, formatBytesRate, formatPct, formatMs, formatCount } from '~/widgets/stats/chartMath'
import { readConnectionInfo, readDeviceInfo, type ConnectionInfo, type DeviceInfo } from '~/monitor/appStats'
import { summarizeAppPerf, readBootPerf, type BootPerf } from '~/monitor/perfSummary'
import { summarizeConnectors } from '~/monitor/connectorStats'
import {
  listWidgetLocations,
  widgetPerfRows,
  groupByScreen,
  groupByWorkspace,
  inventoryCounts,
  mergeConnectorInventory,
  type ConnectorInventoryRow,
  type WidgetPerfRow,
  type GroupPerfRow
} from '~/monitor/breakdown'
import { dataHubStats } from '~/connections/dataHub'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'
import { formatRelativeTime } from '~/utils/relativeTime'
import type { MonitorPerfTile } from '~/components/monitor/MonitorPerfTiles.vue'
import type { MonitorBreakdownRow } from '~/components/monitor/MonitorBreakdown.vue'

const { t } = useI18n({ useScope: 'global' })
const appStats = useAppStats()
const widgetStats = useWidgetStats()
const { workspaces } = useDashboards()
const { connections } = useConnections()
const widgetConn = useWidgetConnections()

onMounted(() => appStats.start())
onBeforeUnmount(() => appStats.stop())

// ---- Application (live ring, 1s cadence) ------------------------------------

/** How much of the ring the charts show: 2 minutes at the 1s cadence. */
const LIVE_WINDOW = 120

const ring = computed(() => appStats.live.value.slice(-LIVE_WINDOW))
const latest = appStats.latest

const liveCpu = computed(() => ring.value.map((s) => s.cpuPct))
const liveMem = computed(() => ring.value.map((s) => (s.heapBytes !== null ? s.heapBytes / (1024 * 1024) : null)))
const liveDom = computed(() => ring.value.map((s) => s.domNodes))
const liveNet = computed(() => ring.value.map((s) => (s.netInBytes / s.winMs) * 1000))

const liveCpuMax = computed(() => Math.max(5, niceMax(Math.max(0, ...liveCpu.value))))
const liveMemMax = computed(() => niceMax(Math.max(0, ...liveMem.value.map((v) => v ?? 0))))
const liveDomMax = computed(() => niceMax(Math.max(1, ...liveDom.value)))
const liveNetMax = computed(() => niceMax(Math.max(0, ...liveNet.value)))

const heapAvailable = computed(() => latest.value?.heapBytes != null)

const cpuValue = computed(() => (latest.value ? formatPct(latest.value.cpuPct) : '—'))
const cpuSub = computed(() => {
  const s = latest.value
  if (!s) return t('monitor.app.collecting')
  const fps = s.fps !== null ? `${Math.round(s.fps)} ${t('monitor.app.fps')} · ` : ''
  return `${fps}${t('monitor.app.congestion')} ${formatMs(s.loopLagMs)}`
})
const memValue = computed(() => {
  const s = latest.value
  if (!s) return '—'
  return s.heapBytes !== null ? formatBytes(s.heapBytes) : formatCount(s.domNodes)
})
const memSub = computed(() => {
  const s = latest.value
  if (!s) return ' '
  if (s.heapBytes !== null && s.heapLimitBytes) {
    const pct = formatPct((s.heapBytes / s.heapLimitBytes) * 100)
    return `${t('monitor.app.ofLimit', { pct, limit: formatBytes(s.heapLimitBytes) })} · ${t('monitor.app.domNodes', { n: formatCount(s.domNodes) })}`
  }
  return t('monitor.app.domNodes', { n: formatCount(s.domNodes) })
})
const netValue = computed(() => {
  const s = latest.value
  return s ? formatBytesRate(s.netInBytes, s.winMs) : '—'
})
const netSub = computed(() => {
  if (!latest.value) return ' '
  const reqs = ring.value.reduce((sum, s) => sum + s.netReqs, 0)
  const fetches = ring.value.reduce((sum, s) => sum + s.netFetchReqs, 0)
  const cached = ring.value.reduce((sum, s) => sum + s.netCacheHits, 0)
  return `${t('monitor.app.requests', { n: formatCount(reqs) })} · ${t('monitor.app.fetchReqs', { n: formatCount(fetches) })} · ${t('monitor.app.cacheHits', { n: formatCount(cached) })}`
})

// ---- Performance (derived from the same ring) --------------------------------

const perf = computed(() => summarizeAppPerf(ring.value))
const boot = ref<BootPerf>({ ttfbMs: null, dclMs: null, loadMs: null, fcpMs: null })
onMounted(() => { boot.value = readBootPerf() })

function dash(v: number | null, fmt: (n: number) => string): string {
  return v === null ? '—' : fmt(v)
}

function formatDelta(n: number | null): string {
  if (n === null) return '—'
  const sign = n > 0 ? '+' : n < 0 ? '-' : ''
  return `${sign}${formatBytes(Math.abs(n))}`
}

const perfTiles = computed<MonitorPerfTile[]>(() => {
  const p = perf.value
  const b = boot.value
  const tiles: MonitorPerfTile[] = [
    { id: 'cpuAvg', label: t('monitor.perf.cpuAvg'), hint: t('monitor.perf.cpuAvgHint'), value: dash(p.cpuAvg, formatPct) },
    { id: 'cpuP95', label: t('monitor.perf.cpuP95'), hint: t('monitor.perf.cpuP95Hint'), value: dash(p.cpuP95, formatPct), warn: (p.cpuP95 ?? 0) >= 50 },
    { id: 'fpsAvg', label: t('monitor.perf.fpsAvg'), hint: t('monitor.perf.fpsAvgHint'), value: p.fpsAvg === null ? '—' : `${Math.round(p.fpsAvg)}` },
    { id: 'hitches', label: t('monitor.perf.hitches'), hint: t('monitor.perf.hitchesHint'), value: formatCount(p.hitchCount), warn: p.hitchCount > 0 },
    { id: 'lagP95', label: t('monitor.perf.lagP95'), hint: t('monitor.perf.lagP95Hint'), value: dash(p.loopLagP95, formatMs) },
    { id: 'longTasks', label: t('monitor.perf.longTasks'), hint: t('monitor.perf.longTasksHint'), value: dash(p.longTaskSharePct, formatPct) },
    { id: 'heapPeak', label: t('monitor.perf.heapPeak'), hint: t('monitor.perf.heapPeakHint'), value: dash(p.heapPeak, formatBytes), sub: p.heapDelta !== null ? formatDelta(p.heapDelta) : undefined },
    { id: 'domPeak', label: t('monitor.perf.domPeak'), hint: t('monitor.perf.domPeakHint'), value: dash(p.domPeak, formatCount) },
    { id: 'netAvg', label: t('monitor.perf.netAvg'), hint: t('monitor.perf.netAvgHint'), value: p.netAvgRate === null ? '—' : formatBytesRate(p.netAvgRate, 1000) },
    { id: 'netReqs', label: t('monitor.perf.netReqs'), hint: t('monitor.perf.netReqsHint'), value: formatCount(p.netReqs), sub: `${t('monitor.perf.fetchReqs')} ${formatCount(p.netFetchReqs)} · ${t('monitor.perf.cacheHits')} ${formatCount(p.netCacheHits)}` },
    { id: 'ttfb', label: t('monitor.perf.ttfb'), hint: t('monitor.perf.ttfbHint'), value: dash(b.ttfbMs, formatMs) },
    { id: 'fcp', label: t('monitor.perf.fcp'), hint: t('monitor.perf.fcpHint'), value: dash(b.fcpMs, formatMs) }
  ]
  return tiles
})

// ---- Dashboard inventory + breakdown ----------------------------------------

const locations = computed(() => listWidgetLocations(workspaces.value))
const widgetRows = computed(() => {
  const now = latest.value?.at ?? Date.now()
  return widgetPerfRows(
    locations.value,
    (id) => widgetStats.latestFor(id),
    (id) => widgetStats.liveFor(id),
    now
  )
})
const counts = computed(() => inventoryCounts(workspaces.value, widgetRows.value))
const screenRows = computed(() => groupByScreen(widgetRows.value, workspaces.value))
const workspaceRows = computed(() => groupByWorkspace(widgetRows.value, workspaces.value))

const connectorLive = computed(() => {
  void latest.value
  return summarizeConnectors(Date.now(), LIVE_WINDOW * 1000)
})
const hub = computed(() => {
  void latest.value
  return dataHubStats()
})

function venueLabel(id: string): string {
  return PROVIDERS[id]?.name || getVenue(id)?.name || id
}

const usedVenueIds = computed(() => {
  const ids = new Set<string>()
  for (const list of Object.values(widgetConn.usage.value)) {
    for (const u of list) ids.add(u.venueId)
  }
  return [...ids]
})

const connectorRows = computed(() => mergeConnectorInventory(
  connectorLive.value,
  Object.values(connections.value).map((c) => ({
    id: c.id,
    venueId: c.venueId,
    label: c.label,
    status: c.status
  })),
  usedVenueIds.value,
  venueLabel
))

type BreakdownTab = 'connectors' | 'widgets' | 'screens' | 'workspaces'
const breakdownTab = ref<BreakdownTab>('connectors')
const breakdownItems = computed(() => ([
  { value: 'connectors', label: t('monitor.breakdown.connectors') },
  { value: 'widgets', label: t('monitor.breakdown.widgets') },
  { value: 'screens', label: t('monitor.breakdown.screens') },
  { value: 'workspaces', label: t('monitor.breakdown.workspaces') }
]))

function ago(at: number | null): string {
  if (at === null) return ''
  const label = formatRelativeTime(at, Date.now(), { now: t('monitor.now') })
  return label ? t('monitor.breakdown.last', { time: label }) : ''
}

function errorLabel(n: number): string {
  return n > 0 && n < 10 ? n.toFixed(1) : `${Math.round(n)}`
}

function connectorPrimary(row: ConnectorInventoryRow): string {
  if (row.idle) return t('monitor.breakdown.idleState')
  const lat = row.latP95 !== null ? ` · ${formatMs(row.latP95)} ${t('monitor.breakdown.p95')}` : row.latAvg !== null ? ` · ${formatMs(row.latAvg)}` : ''
  const err = row.errorRatePct > 0 ? ` · ${errorLabel(row.errorRatePct)}%` : ''
  return `${t('monitor.breakdown.reqs', { n: formatCount(row.reqs) })}${lat}${err}`
}

function connectorSecondary(row: ConnectorInventoryRow): string {
  const parts: string[] = []
  if (row.ticks) parts.push(t('monitor.breakdown.ticks', { n: formatCount(row.ticks) }))
  if (row.inBytes || row.tickBytes) parts.push(formatBytes(row.inBytes + row.tickBytes))
  if (row.fail) parts.push(t('monitor.breakdown.errors', { n: formatCount(row.fail) }))
  const last = ago(row.lastAt)
  if (last) parts.push(last)
  if (row.status === 'error') parts.push(t('monitor.breakdown.statusError'))
  if (row.status === 'unverified') parts.push(t('monitor.breakdown.statusUnverified'))
  return parts.join(' · ')
}

function widgetPrimary(row: WidgetPerfRow): string {
  if (row.state !== 'running') return t(`monitor.breakdown.${row.state === 'parked' ? 'parked' : 'idleState'}`)
  const lat = row.netLatMs !== null ? ` · ${formatMs(row.netLatMs)}` : ''
  const fps = row.fps !== null ? ` · ${Math.round(row.fps)} ${t('monitor.app.fps')}` : ''
  return `${formatPct(row.cpuPct)} · ${formatBytesRate(row.netRate, 1000)}${lat}${fps}`
}

function widgetSecondary(row: WidgetPerfRow): string {
  const parts = [row.screenName, row.workspaceName]
  if (row.latP95 !== null) parts.push(`${t('monitor.breakdown.p95')} ${formatMs(row.latP95)}`)
  if (row.netReqs) parts.push(t('monitor.breakdown.reqs', { n: formatCount(row.netReqs) }))
  const last = ago(row.lastAt)
  if (last) parts.push(last)
  return parts.filter(Boolean).join(' · ')
}

function groupPrimary(row: GroupPerfRow): string {
  return `${t('monitor.breakdown.runningOf', { running: row.running, total: row.widgetCount })} · ${formatPct(row.cpuPct)}`
}

function groupSecondary(row: GroupPerfRow): string {
  const parts = [formatBytesRate(row.netRate, 1000)]
  if (row.netReqs) parts.push(t('monitor.breakdown.reqs', { n: formatCount(row.netReqs) }))
  if (row.latAvg !== null) parts.push(`${t('monitor.breakdown.latency')} ${formatMs(row.latAvg)}`)
  if (row.parked) parts.push(t('monitor.inventory.parked', { n: row.parked }))
  return parts.join(' · ')
}

function connectorTag(row: ConnectorInventoryRow): string | undefined {
  if (row.idle) return t('monitor.breakdown.idleState')
  if (row.errorRatePct > 0) return t('monitor.breakdown.statusError')
  return undefined
}

const breakdownRows = computed<MonitorBreakdownRow[]>(() => {
  if (breakdownTab.value === 'connectors') {
    return connectorRows.value.map((row) => ({
      id: row.venueId,
      title: row.label,
      primary: connectorPrimary(row),
      secondary: connectorSecondary(row),
      barPct: row.errorRatePct > 0 ? Math.min(100, row.errorRatePct) : undefined,
      warn: row.errorRatePct > 0 || row.status === 'error',
      tag: connectorTag(row)
    }))
  }
  if (breakdownTab.value === 'widgets') {
    return widgetRows.value.map((row) => ({
      id: row.id,
      title: row.title,
      primary: widgetPrimary(row),
      secondary: widgetSecondary(row),
      barPct: row.state === 'running' ? Math.min(100, row.cpuPct) : 0,
      tag: row.state === 'running' ? undefined : t(`monitor.breakdown.${row.state === 'parked' ? 'parked' : 'idleState'}`)
    }))
  }
  const groups = breakdownTab.value === 'screens' ? screenRows.value : workspaceRows.value
  return groups.map((row) => ({
    id: row.id,
    title: row.title,
    primary: groupPrimary(row),
    secondary: groupSecondary(row),
    barPct: Math.min(100, row.cpuPct)
  }))
})

const breakdownEmpty = computed(() => {
  switch (breakdownTab.value) {
    case 'connectors': return t('monitor.breakdown.emptyConnectors')
    case 'widgets': return t('monitor.breakdown.emptyWidgets')
    case 'screens': return t('monitor.breakdown.emptyScreens')
    default: return t('monitor.breakdown.emptyWorkspaces')
  }
})

const breakdownHint = computed(() => {
  switch (breakdownTab.value) {
    case 'connectors': return t('monitor.breakdown.connectorHint')
    case 'widgets': return t('monitor.breakdown.widgetHint')
    case 'screens': return t('monitor.breakdown.screenHint')
    default: return t('monitor.breakdown.workspaceHint')
  }
})

// ---- System -----------------------------------------------------------------

const device = ref<DeviceInfo | null>(null)
const connection = ref<ConnectionInfo | null>(null)
const storage = ref<{ usage: number, quota: number } | null>(null)

async function refreshSlow() {
  connection.value = readConnectionInfo()
  try {
    const est = await navigator.storage?.estimate()
    if (est) storage.value = { usage: est.usage ?? 0, quota: est.quota ?? 0 }
  }
  catch { /* not reported: the row says so */ }
}

let slowTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  device.value = readDeviceInfo()
  void refreshSlow()
  slowTimer = setInterval(() => { void refreshSlow() }, 15_000)
})
onBeforeUnmount(() => {
  if (slowTimer) clearInterval(slowTimer)
})

function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`
  if (m > 0) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${s % 60}s`
}

const uptime = computed(() => {
  void latest.value
  return import.meta.client ? formatDuration(performance.now()) : '—'
})

const storageValue = computed(() => {
  const s = storage.value
  if (!s) return t('monitor.system.unavailable')
  return t('monitor.system.storageOf', { used: formatBytes(s.usage), quota: formatBytes(s.quota) })
})
const storagePct = computed(() => {
  const s = storage.value
  return s && s.quota > 0 ? Math.min(100, (s.usage / s.quota) * 100) : 0
})
const deviceValue = computed(() => {
  const d = device.value
  if (!d || (d.cores === null && d.deviceMemoryGb === null)) return t('monitor.system.unavailable')
  const parts: string[] = []
  if (d.cores !== null) parts.push(t('monitor.system.cores', { n: d.cores }))
  if (d.deviceMemoryGb !== null) parts.push(t('monitor.system.deviceMemory', { n: d.deviceMemoryGb }))
  return parts.join(' · ')
})
const connectionValue = computed(() => {
  const c = connection.value
  if (!c) return t('monitor.system.unavailable')
  const parts: string[] = []
  if (c.effectiveType) parts.push(c.effectiveType)
  if (c.downlinkMbps !== null) parts.push(`${c.downlinkMbps} Mbps`)
  if (c.rttMs !== null) parts.push(`${formatMs(c.rttMs)} RTT`)
  return parts.length ? parts.join(' · ') : t('monitor.system.unavailable')
})
</script>

<template>
  <div class="monitor-root flex min-h-0 min-w-0 flex-col gap-3 overflow-x-hidden overflow-y-auto p-3">
    <!-- Application -->
    <section class="flex flex-col gap-2">
      <div class="flex items-center justify-between gap-2">
        <span class="flex items-center gap-1">
          <span class="text-xs font-medium text-highlighted">{{ t('monitor.app.title') }}</span>
          <MonitorHint :text="t('monitor.app.blurb')" />
        </span>
        <span class="flex items-center gap-1.5 text-[10px] font-medium text-muted">
          <span class="live-dot" aria-hidden="true" />
          {{ t('monitor.app.live') }}
        </span>
      </div>

      <div class="stat-card">
        <div class="stat-head">
          <span class="stat-dot" style="background: var(--stat-cpu)" aria-hidden="true" />
          <span class="stat-label">{{ t('monitor.app.cpu') }}</span>
          <span class="stat-tag">{{ t('monitor.app.estimate') }}</span>
          <MonitorHint :text="t('monitor.app.cpuHint')" />
        </div>
        <div class="stat-value" :aria-label="`${t('monitor.app.cpu')}: ${cpuValue}`">{{ cpuValue }}</div>
        <div class="stat-sub">{{ cpuSub }}</div>
        <div class="h-12">
          <WidgetsStatsChart :values="liveCpu" :max="liveCpuMax" color="var(--stat-cpu)" :ariaLabel="t('monitor.app.chartAria.cpu')" />
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-head">
          <span class="stat-dot" style="background: var(--stat-mem)" aria-hidden="true" />
          <span class="stat-label">{{ heapAvailable ? t('monitor.app.memory') : t('monitor.app.domNodesLabel') }}</span>
          <MonitorHint :text="t('monitor.app.memoryHint')" />
        </div>
        <div class="stat-value" :aria-label="`${t('monitor.app.memory')}: ${memValue}`">{{ memValue }}</div>
        <div class="stat-sub">{{ memSub }}</div>
        <div class="h-12">
          <WidgetsStatsChart
            :values="heapAvailable ? liveMem : liveDom"
            :max="heapAvailable ? liveMemMax : liveDomMax"
            color="var(--stat-mem)"
            :ariaLabel="t('monitor.app.chartAria.memory')"
          />
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-head">
          <span class="stat-dot" style="background: var(--stat-net)" aria-hidden="true" />
          <span class="stat-label">{{ t('monitor.app.network') }}</span>
          <MonitorHint :text="t('monitor.app.networkHint')" />
        </div>
        <div class="stat-value" :aria-label="`${t('monitor.app.network')}: ${netValue}`">{{ netValue }}</div>
        <div class="stat-sub">{{ netSub }}</div>
        <div class="h-12">
          <WidgetsStatsChart :values="liveNet" :max="liveNetMax" color="var(--stat-net)" :ariaLabel="t('monitor.app.chartAria.network')" />
        </div>
      </div>
    </section>

    <!-- Performance -->
    <section class="flex flex-col gap-2">
      <span class="flex items-center gap-1">
        <span class="text-xs font-medium text-highlighted">{{ t('monitor.perf.title') }}</span>
        <MonitorHint :text="t('monitor.perf.blurb')" />
      </span>
      <MonitorPerfTiles :tiles="perfTiles" />
    </section>

    <!-- Dashboard inventory -->
    <section class="flex flex-col gap-2">
      <span class="flex items-center gap-1">
        <span class="text-xs font-medium text-highlighted">{{ t('monitor.inventory.title') }}</span>
        <MonitorHint :text="t('monitor.inventory.blurb')" />
      </span>
      <div class="flex flex-wrap gap-x-3 gap-y-1 rounded-lg border border-default px-2.5 py-1.5 text-[11px] tabular-nums text-muted">
        <span>{{ t('monitor.inventory.workspaces', { n: counts.workspaces }) }}</span>
        <span>{{ t('monitor.inventory.screens', { n: counts.screens }) }}</span>
        <span>{{ t('monitor.inventory.widgets', { n: counts.widgets }) }}</span>
        <span>{{ t('monitor.inventory.running', { n: counts.running }) }}</span>
        <span v-if="counts.parked">{{ t('monitor.inventory.parked', { n: counts.parked }) }}</span>
        <span v-if="counts.hidden">{{ t('monitor.inventory.hidden', { n: counts.hidden }) }}</span>
      </div>
    </section>

    <!-- Breakdown -->
    <section class="flex flex-col gap-2">
      <div class="flex items-center justify-between gap-2">
        <span class="flex items-center gap-1">
          <span class="text-xs font-medium text-highlighted">{{ t('monitor.breakdown.title') }}</span>
          <MonitorHint :text="breakdownHint" />
        </span>
      </div>
      <UiSegmentedControl
        :model-value="breakdownTab"
        :items="breakdownItems"
        size="xs"
        fill
        @update:model-value="breakdownTab = ($event as BreakdownTab) ?? 'connectors'"
      />
      <p
        v-if="breakdownTab === 'connectors' && (hub.streams || hub.historyHits || hub.historyMisses)"
        class="flex items-center gap-1 px-0.5 text-[10px] text-dimmed"
      >
        <span>{{ t('monitor.breakdown.hub', { streams: hub.streams, hits: hub.historyHits, misses: hub.historyMisses }) }}</span>
        <MonitorHint :text="t('monitor.breakdown.hubHint')" />
      </p>
      <p
        v-if="breakdownTab === 'connectors' && connectorRows.length && connectorRows.every((r) => r.idle)"
        class="px-0.5 text-[10px] text-dimmed"
      >
        {{ t('monitor.breakdown.idleConnectors') }}
      </p>
      <MonitorBreakdown :rows="breakdownRows" :empty="breakdownEmpty" />
    </section>

    <!-- System -->
    <section class="flex flex-col gap-2">
      <span class="flex items-center gap-1">
        <span class="text-xs font-medium text-highlighted">{{ t('monitor.system.title') }}</span>
        <MonitorHint :text="t('monitor.system.blurb')" />
      </span>
      <div class="flex flex-col divide-y divide-default rounded-lg border border-default">
        <div class="flex flex-col gap-1 px-2.5 py-1.5">
          <div class="flex items-baseline justify-between gap-2 text-[11px]">
            <span class="flex items-center gap-1 text-muted">
              {{ t('monitor.system.storage') }}
              <MonitorHint :text="t('monitor.system.storageHint')" />
            </span>
            <span class="tabular-nums text-default">{{ storageValue }}</span>
          </div>
          <div v-if="storage" class="h-0.5 overflow-hidden rounded-full bg-elevated" aria-hidden="true">
            <div class="h-full rounded-full bg-primary" :style="{ width: `${storagePct}%` }" />
          </div>
        </div>
        <div class="flex items-baseline justify-between gap-2 px-2.5 py-1.5 text-[11px]">
          <span class="flex items-center gap-1 text-muted">
            {{ t('monitor.system.device') }}
            <MonitorHint :text="t('monitor.system.deviceHint')" />
          </span>
          <span class="tabular-nums text-default">{{ deviceValue }}</span>
        </div>
        <div class="flex items-baseline justify-between gap-2 px-2.5 py-1.5 text-[11px]">
          <span class="flex items-center gap-1 text-muted">
            {{ t('monitor.system.connection') }}
            <MonitorHint :text="t('monitor.system.connectionHint')" />
          </span>
          <span class="tabular-nums text-default">{{ connectionValue }}</span>
        </div>
        <div class="flex items-baseline justify-between gap-2 px-2.5 py-1.5 text-[11px]">
          <span class="flex items-center gap-1 text-muted">
            {{ t('monitor.system.session') }}
            <MonitorHint :text="t('monitor.system.sessionHint')" />
          </span>
          <span class="tabular-nums text-default">{{ uptime }}</span>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* Fixed, dataviz-validated series hues (light AND dark surface) — deliberately
   NOT the user's accent, and the SAME hues the widget Stats tab uses, so "CPU"
   keeps one color everywhere it appears. */
.monitor-root {
  --stat-cpu: #e17100;
  --stat-mem: #2b7fff;
  --stat-net: #00a63e;
}
.stat-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid var(--ui-border);
  border-radius: 0.5rem;
  padding: 8px 10px 4px;
  background: color-mix(in srgb, var(--ui-bg-elevated) 40%, transparent);
  min-width: 0;
}
.stat-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 16px;
}
.stat-dot {
  width: 7px;
  height: 7px;
  border-radius: 9999px;
  flex: none;
}
.stat-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--ui-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stat-tag {
  font-size: 9px;
  color: var(--ui-text-dimmed);
  border: 1px solid var(--ui-border);
  border-radius: 9999px;
  padding: 0 5px;
  flex: none;
}
/* Values wear text tokens, never the series color — the dot carries identity. */
.stat-value {
  font-size: 18px;
  font-weight: 600;
  line-height: 1.2;
  height: 22px;
  color: var(--ui-text-highlighted);
  font-variant-numeric: tabular-nums;
}
.stat-sub {
  font-size: 10px;
  height: 14px;
  color: var(--ui-text-dimmed);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: var(--ui-success);
  animation: monitor-pulse 1.6s ease-in-out infinite;
}
@keyframes monitor-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
@media (prefers-reduced-motion: reduce) {
  .live-dot {
    animation: none;
  }
}
</style>
