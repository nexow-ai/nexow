<script setup lang="ts">
// The Monitor panel's body — three sections in one scroller:
//
//   Application — live cards (main-thread load, memory, network) over 2-minute
//     sparklines, sampled at 1s by useAppStats while this body is mounted.
//   Dashboard — the running widgets' share, read from the SAME probes the
//     widget Stats tab records (useWidgetStats), so the two never disagree.
//   System — storage, device, connection and session readouts.
//
// Charts reuse WidgetsStatsChart and the chartMath formatters; series hues are
// the same fixed, dataviz-validated hexes as the Stats tab (NOT the user's
// accent — see the NoticesTab doctrine), so App CPU here and widget CPU there
// wear the same color for the same meaning.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { niceMax, formatBytes, formatBytesRate, formatPct, formatMs, formatCount } from '~/widgets/stats/chartMath'
import { readConnectionInfo, readDeviceInfo, type ConnectionInfo, type DeviceInfo } from '~/monitor/appStats'

const { t } = useI18n({ useScope: 'global' })
const appStats = useAppStats()
const widgetStats = useWidgetStats()
const { workspaces } = useDashboards()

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

// Tile readouts as computed strings: fixed-height rows, and vue-tsc can't
// narrow `latest` across separate template expressions (the StatsTab lesson).
const cpuValue = computed(() => (latest.value ? formatPct(latest.value.cpuPct) : '—'))
const cpuSub = computed(() => {
  const s = latest.value
  if (!s) return ' '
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
/** Request total across the visible window (the card's sub-line). */
const netSub = computed(() => {
  if (!latest.value) return ' '
  const reqs = ring.value.reduce((sum, s) => sum + s.netReqs, 0)
  return `${t('monitor.app.requests', { n: formatCount(reqs) })} · ${t('monitor.app.window')}`
})

// ---- Dashboard (per-widget probes, shared with the Stats tab) ---------------

interface WidgetRow {
  id: string
  title: string
  cpuPct: number
  netRate: number
  fps: number | null
}

/** A widget with no probe newer than this is not running (canvas cadence is 5s;
 *  parked widgets skip their ticks entirely). */
const FRESH_MS = 12_000

const widgetRows = computed<WidgetRow[]>(() => {
  const now = latest.value?.at ?? Date.now()
  const rows: WidgetRow[] = []
  const seen = new Set<string>()
  for (const ws of workspaces.value) {
    for (const screen of ws.dashboards ?? []) {
      for (const w of screen.widgets ?? []) {
        if (seen.has(w.id)) continue
        seen.add(w.id)
        const s = widgetStats.latestFor(w.id)
        if (!s || s.paused || now - s.at > FRESH_MS) continue
        rows.push({
          id: w.id,
          title: w.title,
          cpuPct: s.cpuPct,
          netRate: ((s.netInBytes + s.netOutBytes) / s.winMs) * 1000,
          fps: s.fps
        })
      }
    }
  }
  rows.sort((a, b) => b.cpuPct - a.cpuPct)
  return rows
})

const widgetTotals = computed(() => widgetRows.value.reduce(
  (acc, r) => {
    acc.cpuPct += r.cpuPct
    acc.netRate += r.netRate
    return acc
  },
  { cpuPct: 0, netRate: 0 }
))

// ---- System (slow readouts: storage, device, connection, session) -----------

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

/** Session uptime — re-read on every sample tick so the row stays live. */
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
        <span class="text-xs font-medium text-highlighted">{{ t('monitor.app.title') }}</span>
        <span class="flex items-center gap-1.5 text-[10px] font-medium text-muted">
          <span class="live-dot" aria-hidden="true" />
          {{ t('monitor.app.live') }}
        </span>
      </div>

      <!-- Main thread -->
      <div class="stat-card" :title="t('monitor.app.cpuHint')">
        <div class="stat-head">
          <span class="stat-dot" style="background: var(--stat-cpu)" aria-hidden="true" />
          <span class="stat-label">{{ t('monitor.app.cpu') }}</span>
          <span class="stat-tag">{{ t('monitor.app.estimate') }}</span>
        </div>
        <div class="stat-value" :aria-label="`${t('monitor.app.cpu')}: ${cpuValue}`">{{ cpuValue }}</div>
        <div class="stat-sub">{{ cpuSub }}</div>
        <div class="h-12">
          <WidgetsStatsChart :values="liveCpu" :max="liveCpuMax" color="var(--stat-cpu)" :ariaLabel="t('monitor.app.chartAria.cpu')" />
        </div>
      </div>

      <!-- Memory -->
      <div class="stat-card" :title="t('monitor.app.memoryHint')">
        <div class="stat-head">
          <span class="stat-dot" style="background: var(--stat-mem)" aria-hidden="true" />
          <span class="stat-label">{{ heapAvailable ? t('monitor.app.memory') : t('monitor.app.domNodesLabel') }}</span>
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

      <!-- Network -->
      <div class="stat-card" :title="t('monitor.app.networkHint')">
        <div class="stat-head">
          <span class="stat-dot" style="background: var(--stat-net)" aria-hidden="true" />
          <span class="stat-label">{{ t('monitor.app.network') }}</span>
        </div>
        <div class="stat-value" :aria-label="`${t('monitor.app.network')}: ${netValue}`">{{ netValue }}</div>
        <div class="stat-sub">{{ netSub }}</div>
        <div class="h-12">
          <WidgetsStatsChart :values="liveNet" :max="liveNetMax" color="var(--stat-net)" :ariaLabel="t('monitor.app.chartAria.network')" />
        </div>
      </div>
    </section>

    <!-- Dashboard -->
    <section class="flex flex-col gap-2">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-medium text-highlighted">{{ t('monitor.dashboard.title') }}</span>
        <span class="text-[10px] font-medium text-muted">{{ t('monitor.dashboard.running', { n: widgetRows.length }) }}</span>
      </div>

      <template v-if="widgetRows.length">
        <div class="flex items-baseline justify-between gap-2 rounded-lg border border-default bg-elevated/40 px-2.5 py-1.5 text-[11px]">
          <span class="text-muted">{{ t('monitor.dashboard.total') }}</span>
          <span class="tabular-nums text-highlighted">
            {{ t('monitor.dashboard.cpuShare') }} {{ formatPct(widgetTotals.cpuPct) }} · {{ formatBytesRate(widgetTotals.netRate, 1000) }}
          </span>
        </div>

        <ul class="flex flex-col gap-1">
          <li
            v-for="row in widgetRows"
            :key="row.id"
            class="flex flex-col gap-1 rounded-lg border border-default px-2.5 py-1.5"
          >
            <div class="flex items-baseline justify-between gap-2">
              <span class="min-w-0 truncate text-[11px] text-default">{{ row.title }}</span>
              <span class="shrink-0 text-[11px] tabular-nums text-muted">
                {{ formatPct(row.cpuPct) }} · {{ formatBytesRate(row.netRate, 1000) }}<template v-if="row.fps !== null"> · {{ Math.round(row.fps) }} {{ t('monitor.app.fps') }}</template>
              </span>
            </div>
            <div class="h-0.5 overflow-hidden rounded-full bg-elevated" aria-hidden="true">
              <div
                class="h-full rounded-full"
                style="background: var(--stat-cpu)"
                :style="{ width: `${Math.min(100, row.cpuPct)}%` }"
              />
            </div>
          </li>
        </ul>
      </template>
      <p v-else class="rounded-lg border border-default px-2.5 py-2 text-[11px] leading-snug text-dimmed">
        {{ t('monitor.dashboard.idle') }}
      </p>
    </section>

    <!-- System -->
    <section class="flex flex-col gap-2">
      <span class="text-xs font-medium text-highlighted">{{ t('monitor.system.title') }}</span>
      <div class="flex flex-col divide-y divide-default rounded-lg border border-default">
        <div class="flex flex-col gap-1 px-2.5 py-1.5">
          <div class="flex items-baseline justify-between gap-2 text-[11px]">
            <span class="text-muted">{{ t('monitor.system.storage') }}</span>
            <span class="tabular-nums text-default">{{ storageValue }}</span>
          </div>
          <div v-if="storage" class="h-0.5 overflow-hidden rounded-full bg-elevated" aria-hidden="true">
            <div class="h-full rounded-full bg-primary" :style="{ width: `${storagePct}%` }" />
          </div>
        </div>
        <div class="flex items-baseline justify-between gap-2 px-2.5 py-1.5 text-[11px]">
          <span class="text-muted">{{ t('monitor.system.device') }}</span>
          <span class="tabular-nums text-default">{{ deviceValue }}</span>
        </div>
        <div class="flex items-baseline justify-between gap-2 px-2.5 py-1.5 text-[11px]">
          <span class="text-muted">{{ t('monitor.system.connection') }}</span>
          <span class="tabular-nums text-default">{{ connectionValue }}</span>
        </div>
        <div class="flex items-baseline justify-between gap-2 px-2.5 py-1.5 text-[11px]">
          <span class="text-muted">{{ t('monitor.system.session') }}</span>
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
