<script setup lang="ts">
// The Stats tab — a live resource monitor for one widget.
//
// The editor panel and the canvas runtime are mutually exclusive (View.vue), so
// while ANY tab is open the widget's real iframe is unmounted. This tab therefore
// runs the widget ITSELF, as a small interactive preview up top (the Terminal
// precedent: a tab that needs a live frame boots its own), sampling it at 1s via
// the Runtime's stats="live" mode. Charts read the shared useWidgetStats store,
// so history captured while the widget ran on the canvas is here too.
//
// Series hues are FIXED, dataviz-validated hex (not the user's accent): a chart
// that repaints when someone changes their theme stops meaning anything — same
// doctrine and palette family as NoticesTab's activity chart. Validated against
// both surfaces (light #fcfcfb / dark #1a1a19): all six checks pass.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { WidgetLogEntry } from '~/widgets/db'
import type { WidgetStatsRollup } from '~/widgets/stats/types'
import { bucketSeries, niceMax, formatBytes, formatBytesRate, formatPct, formatMs, formatCount, type SeriesPoint } from '~/widgets/stats/chartMath'
import { RUNTIME_RANGES, STATS_RANGES, STATS_RANGE_CONFIG, windowSinceFor, type StatsRange } from '~/widgets/stats/activity'
import { readPcWidget } from '~/utils/dashboard/pcWidget'

const props = defineProps<{
  widgetId: string
  widgetTitle: string
  /** The widget's lineage: its backend and public API activity are filed under it. */
  lineageId?: string | null
  /** It has a backend (app.json). */
  isApp?: boolean
  /** It publishes a declarative public API. */
  hasApi?: boolean
}>()

const emit = defineEmits<{
  // Preview console output — flows up to View.handleLog so the Terminal tab's
  // history stays whole across surfaces.
  log: [WidgetLogEntry]
}>()

const { t } = useI18n({ useScope: 'global' })
const stats = useWidgetStats()
const { activeCode, activeFiles, loadCode } = useWidgetCode()
const loaded = ref(false)
/** A PC widget's machine key: its metered time is part of this widget's spend. */
const vmKey = computed(() => readPcWidget(activeCode.value)?.vmId ?? null)

onMounted(async () => {
  await loadCode(props.widgetId)
  loaded.value = true
  await stats.hydrateHistory(props.widgetId)
})

// ---- live view (the in-memory ring, 1s cadence while this tab is open) ------

/** How much of the ring the live charts show: 2 minutes at the live cadence. */
const LIVE_WINDOW = 120

const ring = computed(() => stats.liveFor(props.widgetId).slice(-LIVE_WINDOW))
const latest = computed(() => stats.latestFor(props.widgetId))

const liveCpu = computed(() => ring.value.map((s) => s.cpuPct))
const liveHeap = computed(() => ring.value.map((s) => (s.heapBytes !== null ? s.heapBytes / (1024 * 1024) : null)))
const liveDom = computed(() => ring.value.map((s) => s.domNodes))
const liveNet = computed(() => ring.value.map((s) => ((s.netInBytes + s.netOutBytes) / s.winMs) * 1000))

const liveCpuMax = computed(() => Math.max(5, niceMax(Math.max(0, ...liveCpu.value))))
const liveHeapMax = computed(() => niceMax(Math.max(0, ...liveHeap.value.map((v) => v ?? 0))))
const liveDomMax = computed(() => niceMax(Math.max(1, ...liveDom.value)))
const liveNetMax = computed(() => niceMax(Math.max(0, ...liveNet.value)))

const heapAvailable = computed(() => latest.value?.heapBytes != null)

/** Totals across the visible live window (the tiles' sub-lines). */
const windowTotals = computed(() =>
  ring.value.reduce(
    (acc, s) => {
      acc.reqs += s.netReqs
      acc.res += s.resCount
      return acc
    },
    { reqs: 0, res: 0 }
  )
)

// ---- tile readouts (computed strings: fixed-height rows, and vue-tsc can't
// narrow `latest` across separate template expressions) ----------------------

const cpuValue = computed(() => (latest.value ? formatPct(latest.value.cpuPct) : '—'))
const cpuSub = computed(() => {
  const s = latest.value
  if (!s) return ' '
  const fps = s.fps !== null ? `${Math.round(s.fps)} ${t('widget.stats.fps')} · ` : ''
  return `${fps}${t('widget.stats.congestion')} ${formatMs(s.loopLagMs)}`
})
const memValue = computed(() => {
  const s = latest.value
  if (!s) return '—'
  return s.heapBytes !== null ? formatBytes(s.heapBytes) : formatCount(s.domNodes)
})
const memSub = computed(() => {
  const s = latest.value
  if (!s) return loaded.value && !heapAvailable.value ? t('widget.stats.heapUnavailable') : ' '
  return `${t('widget.stats.domNodes', { n: formatCount(s.domNodes) })} · ${t('widget.stats.stateSize', { size: formatBytes(s.stateBytes) })}`
})
const netValue = computed(() => {
  const s = latest.value
  return s ? formatBytesRate(s.netInBytes + s.netOutBytes, s.winMs) : '—'
})
const netSub = computed(() => {
  const s = latest.value
  if (!s) return ' '
  const lat = s.netLatMs !== null ? ` · ${formatMs(s.netLatMs)}` : ''
  return `${t('widget.stats.requests', { n: formatCount(windowTotals.value.reqs) })} · ${t('widget.stats.assetLoads', { n: formatCount(windowTotals.value.res) })}${lat}`
})

// ---- history ------------------------------------------------------------------
// One range for everything below the live cards: the server's activity (credits, backend,
// API — kept 6 months) and the device-local runtime rollups (kept 7 days).

type Range = StatsRange
const range = ref<Range>('1h')
const rangeItems = computed(() => STATS_RANGES.map((value) => ({ value, label: t(`widget.stats.range.${value}`) })))

const RANGE_CONFIG = STATS_RANGE_CONFIG
/** The runtime rollups only cover 7 days; past that the runtime charts step aside. */
const runtimeInRange = computed(() => RUNTIME_RANGES.has(range.value))

// The window's "now" edge, refreshed on a slow tick so an open tab's history
// keeps sliding without recomputing every second.
const nowTick = ref(Date.now())
let nowTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  nowTimer = setInterval(() => { nowTick.value = Date.now() }, 30_000)
})
onBeforeUnmount(() => {
  if (nowTimer) clearInterval(nowTimer)
  void stats.flush().catch(() => {})
})

const windowSince = computed(() => windowSinceFor(range.value, nowTick.value))

const rows = computed(() => stats.historyFor(props.widgetId))
const hasHeapHistory = computed(() => rows.value.some((r) => r.heapAvg !== null))

function series(pick: (r: WidgetStatsRollup) => number | null): (number | null)[] {
  const { bucketMs, buckets } = RANGE_CONFIG[range.value]
  const points: SeriesPoint[] = rows.value.map((r) => ({ t: r.ts, v: pick(r) }))
  return bucketSeries(points, windowSince.value, bucketMs, buckets)
}

const histCpu = computed(() => series((r) => r.cpuAvg))
// No heap on this browser: chart the DOM footprint instead so the memory panel
// still tells a story, and label it accordingly.
const histMem = computed(() =>
  hasHeapHistory.value
    ? series((r) => (r.heapAvg !== null ? r.heapAvg / (1024 * 1024) : null))
    : series((r) => r.domAvg)
)
const histNet = computed(() => series((r) => (r.netInBytes + r.netOutBytes) / 60))

const histCpuMax = computed(() => Math.max(5, niceMax(Math.max(0, ...histCpu.value.map((v) => v ?? 0)))))
const histMemMax = computed(() => niceMax(Math.max(0, ...histMem.value.map((v) => v ?? 0))))
const histNetMax = computed(() => niceMax(Math.max(0, ...histNet.value.map((v) => v ?? 0))))

const hasHistory = computed(() => rows.value.length > 0)

// Shared hover/pin: the three history charts sit on one time axis, so pointing
// at any of them reads the same moment in all three (and the readout).
const hovered = ref<number | null>(null)
const pinned = ref<number | null>(null)
const activeBucket = computed(() => hovered.value ?? pinned.value)

function bucketLabel(i: number): string {
  const { bucketMs } = RANGE_CONFIG[range.value]
  const at = new Date(windowSince.value + i * bucketMs)
  if (range.value === '6mo') return at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  if (range.value === '30d') return at.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit' })
  return range.value === '7d'
    ? at.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
    : at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

const readout = computed(() => {
  const i = activeBucket.value
  if (i === null) return null
  const cpu = histCpu.value[i] ?? null
  const mem = histMem.value[i] ?? null
  const net = histNet.value[i] ?? null
  const memText = mem === null
    ? '—'
    : hasHeapHistory.value ? formatBytes(mem * 1024 * 1024) : formatCount(mem)
  return {
    when: bucketLabel(i),
    cpu: cpu === null ? '—' : formatPct(cpu),
    mem: memText,
    net: net === null ? '—' : formatBytesRate(net, 1000)
  }
})

const axisStart = computed(() => bucketLabel(0))
const axisEnd = computed(() => bucketLabel(RANGE_CONFIG[range.value].buckets - 1))

const memoryLabel = computed(() =>
  hasHeapHistory.value || heapAvailable.value ? t('widget.stats.memory') : t('widget.stats.domNodesLabel')
)
</script>

<template>
  <div class="stats-root flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-1">
    <!-- Live preview: the widget itself, running. Interactive on purpose —
         poking it and watching the charts answer is half the point. -->
    <div class="relative h-44 shrink-0 overflow-hidden rounded-lg border border-default bg-default">
      <WidgetsRuntime
        v-if="loaded && activeCode"
        :code="activeCode"
        :files="activeFiles"
        :widget-id="widgetId"
        :title="widgetTitle"
        stats="live"
        @log="emit('log', $event)"
      />
      <div v-else-if="loaded" class="flex h-full items-center justify-center px-4 text-center text-xs text-dimmed">
        {{ t('widget.stats.notRunning') }}
      </div>
      <div class="pointer-events-none absolute right-2 top-2 flex items-center gap-1.5 rounded-full bg-default/80 px-2 py-0.5 text-[10px] font-medium text-muted backdrop-blur">
        <span v-if="latest?.paused">{{ t('widget.stats.paused') }}</span>
        <template v-else>
          <span class="live-dot" aria-hidden="true" />
          {{ t('widget.stats.preview') }}
        </template>
      </div>
    </div>

    <!-- Live metric cards: value row + 2-minute sparkline each. Fixed-height
         readouts so a changing number never shifts the layout. -->
    <div class="grid shrink-0 grid-cols-1 gap-2 sm:grid-cols-3">
      <!-- CPU -->
      <div class="stat-card" :title="t('widget.stats.cpuHint')">
        <div class="stat-head">
          <span class="stat-dot" style="background: var(--stat-cpu)" aria-hidden="true" />
          <span class="stat-label">{{ t('widget.stats.cpu') }}</span>
        </div>
        <div class="stat-value" :aria-label="`${t('widget.stats.cpu')}: ${cpuValue}`">{{ cpuValue }}</div>
        <div class="stat-sub">{{ cpuSub }}</div>
        <div class="h-12">
          <WidgetsStatsChart :values="liveCpu" :max="liveCpuMax" color="var(--stat-cpu)" :ariaLabel="t('widget.stats.chartAria.cpu')" />
        </div>
      </div>

      <!-- Memory -->
      <div class="stat-card" :title="t('widget.stats.memoryHint')">
        <div class="stat-head">
          <span class="stat-dot" style="background: var(--stat-mem)" aria-hidden="true" />
          <span class="stat-label">{{ memoryLabel }}</span>
          <span v-if="heapAvailable" class="stat-tag">{{ t('widget.stats.appWide') }}</span>
        </div>
        <div class="stat-value" :aria-label="`${memoryLabel}: ${memValue}`">{{ memValue }}</div>
        <div class="stat-sub">{{ memSub }}</div>
        <div class="h-12">
          <WidgetsStatsChart
            :values="heapAvailable ? liveHeap : liveDom"
            :max="heapAvailable ? liveHeapMax : liveDomMax"
            color="var(--stat-mem)"
            :ariaLabel="t('widget.stats.chartAria.memory')"
          />
        </div>
      </div>

      <!-- Network -->
      <div class="stat-card" :title="t('widget.stats.networkHint')">
        <div class="stat-head">
          <span class="stat-dot" style="background: var(--stat-net)" aria-hidden="true" />
          <span class="stat-label">{{ t('widget.stats.network') }}</span>
        </div>
        <div class="stat-value" :aria-label="`${t('widget.stats.network')}: ${netValue}`">{{ netValue }}</div>
        <div class="stat-sub">{{ netSub }}</div>
        <div class="h-12">
          <WidgetsStatsChart :values="liveNet" :max="liveNetMax" color="var(--stat-net)" :ariaLabel="t('widget.stats.chartAria.network')" />
        </div>
      </div>
    </div>

    <!-- History: one range for the activity below and the runtime charts. -->
    <div class="flex shrink-0 flex-col gap-2 rounded-lg border border-default bg-default/40 p-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs font-medium text-highlighted">{{ t('widget.stats.history') }}</span>
        <UiSegmentedControl
          :model-value="range"
          :items="rangeItems"
          size="xs"
          class="shrink-0"
          @update:model-value="range = ($event as Range) ?? '1h'; pinned = null; hovered = null"
        />
      </div>

      <!-- What the widget cost and did on the server: credits, agents, backend, public API. -->
      <WidgetsStatsActivity
        :widget-id="widgetId"
        :lineage-id="lineageId ?? null"
        :is-app="isApp"
        :has-api="hasApi"
        :vm-key="vmKey"
        :range="range"
        :since="windowSince"
        :active-index="activeBucket"
        :pinned-index="pinned"
        :bucket-label="bucketLabel"
        @hover="hovered = $event"
        @pin="pinned = $event"
      />

      <span class="mt-1 text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ t('widget.stats.activity.runtime') }}</span>
      <div v-if="!runtimeInRange" class="flex h-12 items-center justify-center px-4 text-center text-xs text-dimmed" data-testid="runtime-range-note">
        {{ t('widget.stats.activity.runtimeOnlyWeek') }}
      </div>
      <template v-else-if="hasHistory">
        <!-- Fixed-height readout: hover/pin details never shift the charts. -->
        <div class="h-4 truncate text-[11px] leading-4 text-muted" aria-live="polite">
          <template v-if="readout">
            {{ readout.when }} · {{ t('widget.stats.cpu') }} {{ readout.cpu }} · {{ memoryLabel }} {{ readout.mem }} · {{ t('widget.stats.network') }} {{ readout.net }}
          </template>
          <span v-else class="text-dimmed">{{ t('widget.stats.pinHint') }}</span>
        </div>

        <div class="flex flex-col gap-2">
          <div v-for="chart in ([
            { key: 'cpu', values: histCpu, max: histCpuMax, color: 'var(--stat-cpu)', aria: t('widget.stats.chartAria.cpu'), label: t('widget.stats.cpu') },
            { key: 'mem', values: histMem, max: histMemMax, color: 'var(--stat-mem)', aria: t('widget.stats.chartAria.memory'), label: memoryLabel },
            { key: 'net', values: histNet, max: histNetMax, color: 'var(--stat-net)', aria: t('widget.stats.chartAria.network'), label: t('widget.stats.network') }
          ])" :key="chart.key" class="flex flex-col gap-0.5">
            <span class="text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ chart.label }}</span>
            <div class="h-16 rounded-md bg-elevated/40">
              <WidgetsStatsChart
                :values="chart.values"
                :max="chart.max"
                :color="chart.color"
                :ariaLabel="chart.aria"
                :active-index="activeBucket"
                interactive
                @hover="hovered = $event"
                @pin="pinned = $event"
              />
            </div>
          </div>
        </div>

        <div class="flex justify-between text-[10px] text-dimmed">
          <span>{{ axisStart }}</span>
          <span>{{ axisEnd }}</span>
        </div>
      </template>
      <div v-else class="flex h-24 items-center justify-center px-4 text-center text-xs text-dimmed">
        {{ t('widget.stats.historyEmpty') }}
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Fixed, dataviz-validated series hues (light AND dark surface) — deliberately
   NOT the user's accent: three series must keep their identity across themes.
   Same family as NoticesTab's activity chart. */
.stats-root {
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
  animation: stats-pulse 1.6s ease-in-out infinite;
}
@keyframes stats-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
</style>
