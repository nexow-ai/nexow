<script setup lang="ts">
// The server half of the Stats tab: what this widget cost and did — AI spend (builder turns,
// a backend's ctx.ai, its cloud agents), a PC widget's machine time, backend invocations,
// public API requests, its own data calls through the host, deploys — as summary tiles, line
// charts with clickable nodes, and the events behind a node. New rows arrive over Realtime
// (coalesced); a 30 s poll is the fallback.
//
// StatsTab owns the range and the shared hover/pin index (so these charts and the runtime
// history read the same moment). A pinned bucket loads its events; no pin lists the range.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { vmActivityScope, type ActivityCategory } from '~/widgets/stats/activityKinds'
import {
  API_SERIES,
  BACKEND_SERIES,
  NETWORK_SERIES,
  SPEND_SERIES,
  STATS_RANGE_CONFIG,
  activityTotals,
  bucketBounds,
  chartHasData,
  seriesCells,
  seriesValues,
  type ActivityChartSeries,
  type ActivitySeriesDef,
  type ActivityTooltipRow,
  type StatsRange
} from '~/widgets/stats/activity'
import { formatCount, formatMs } from '~/widgets/stats/chartMath'

const props = defineProps<{
  widgetId: string
  lineageId?: string | null
  /** The widget has a backend (app.json): the Backend chart shows even while empty. */
  isApp?: boolean
  /** The widget publishes a declarative API: the Public API chart shows even while empty. */
  hasApi?: boolean
  /** A PC widget's machine key: its metered time is filed under vm:<key>. */
  vmKey?: string | null
  range: StatsRange
  since: number
  activeIndex: number | null
  pinnedIndex: number | null
  bucketLabel: (index: number) => string
}>()

const emit = defineEmits<{
  hover: [index: number | null]
  pin: [index: number | null]
}>()

const { t } = useI18n({ useScope: 'global' })
const a = (key: string, params?: Record<string, unknown>) => t(`widget.stats.activity.${key}`, params ?? {})

const activity = useWidgetActivity({
  widgetId: () => props.widgetId,
  lineageId: () => props.lineageId,
  extraScopes: () => (props.vmKey ? [vmActivityScope(props.vmKey)] : []),
  // Something new happened: refresh the totals and the list in view.
  onLive: () => {
    refresh()
    reloadEvents()
  }
})
const buckets = computed(() => STATS_RANGE_CONFIG[props.range].buckets)

// ---- loading -----------------------------------------------------------------------

const REFRESH_MS = 30_000
let timer: ReturnType<typeof setInterval> | null = null

function refresh() {
  void activity.loadSeries(props.range, props.since)
}

onMounted(() => {
  refresh()
  timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    refresh()
  }, REFRESH_MS)
})
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
watch(() => [props.range, props.since, props.lineageId, props.widgetId, props.vmKey] as const, refresh)

// ---- totals + charts ---------------------------------------------------------------

const totals = computed(() => activityTotals(activity.grid.value))

function chartSeries(defs: readonly ActivitySeriesDef[]): ActivityChartSeries[] {
  return defs.map((d) => ({
    key: d.key,
    label: a(`series.${d.labelKey}`),
    color: d.color,
    values: seriesValues(seriesCells(activity.grid.value, d, buckets.value), d.measure)
  }))
}

const spendSeries = computed(() => chartSeries(SPEND_SERIES))
const backendSeries = computed(() => chartSeries(BACKEND_SERIES))
const apiSeries = computed(() => chartSeries(API_SERIES))
const networkSeries = computed(() => chartSeries(NETWORK_SERIES))

/** All cells of a chart's category, for its tooltip extras and error rings. */
function categoryCells(category: ActivityCategory) {
  return seriesCells(activity.grid.value, { key: 'build', labelKey: '', color: '', category, kinds: [], measure: 'n' }, buckets.value)
}
const aiCells = computed(() => categoryCells('ai'))
const backendCells = computed(() => categoryCells('backend'))
const apiCells = computed(() => categoryCells('api'))
const networkCells = computed(() => categoryCells('network'))

const backendErrors = computed(() => backendCells.value.map((c) => c.errors > 0))
const apiErrorBuckets = computed(() => apiCells.value.map((c) => c.errors > 0))
const aiErrors = computed(() => aiCells.value.map((c) => c.errors > 0))
const networkErrors = computed(() => networkCells.value.map((c) => c.errors > 0))

// Every widget is built by AI, so its spend chart always shows; the other two show for a
// widget that can have that traffic, or once there is some.
const showBackend = computed(() => !!props.isApp || chartHasData(activity.grid.value, BACKEND_SERIES))
const showApi = computed(() => !!props.hasApi || chartHasData(activity.grid.value, API_SERIES))
const showNetwork = computed(() => chartHasData(activity.grid.value, NETWORK_SERIES))

const fmtCredits = (v: number) => formatCount(Math.round(v))
const fmtCount = (v: number) => formatCount(Math.round(v))

function spendExtras(i: number): ActivityTooltipRow[] {
  const c = aiCells.value[i]
  if (!c || c.n === 0) return []
  const rows: ActivityTooltipRow[] = [
    { label: a('tip.tokens'), value: formatCount(c.tokens) },
    { label: a('tip.calls'), value: formatCount(c.n) }
  ]
  if (c.errors) rows.push({ label: a('tip.failed'), value: formatCount(c.errors) })
  return rows
}
function backendExtras(i: number): ActivityTooltipRow[] {
  const c = backendCells.value[i]
  if (!c || c.n === 0) return []
  const rows: ActivityTooltipRow[] = [{ label: a('tip.avgMs'), value: formatMs(c.msSum / c.n) }]
  if (c.errors) rows.push({ label: a('tip.failed'), value: formatCount(c.errors) })
  return rows
}
function networkExtras(i: number): ActivityTooltipRow[] {
  const c = networkCells.value[i]
  if (!c || c.n === 0) return []
  const rows: ActivityTooltipRow[] = []
  if (c.msSum > 0) rows.push({ label: a('tip.avgMs'), value: formatMs(c.msSum / c.n) })
  if (c.errors) rows.push({ label: a('tip.failed'), value: formatCount(c.errors) })
  return rows
}
function apiExtras(i: number): ActivityTooltipRow[] {
  const c = apiCells.value[i]
  if (!c || c.n === 0) return []
  return [
    { label: a('tip.avgMs'), value: formatMs(c.msSum / c.n) },
    { label: a('tip.maxMs'), value: formatMs(c.msMax) }
  ]
}

const tiles = computed(() => {
  const tt = totals.value
  return [
    {
      key: 'credits',
      label: a('tiles.credits'),
      value: formatCount(tt.credits),
      sub: tt.computeCredits > 0
        ? a('tiles.pcCredits', { n: formatCount(tt.computeCredits) })
        : a('tiles.aiCalls', { n: formatCount(tt.aiCalls) })
    },
    { key: 'tokens', label: a('tiles.tokens'), value: formatCount(tt.tokens), sub: ' ' },
    {
      key: 'backend',
      label: a('tiles.backend'),
      value: formatCount(tt.backend),
      sub: tt.backendErrors ? a('tiles.failed', { n: formatCount(tt.backendErrors) }) : ' ',
      warn: tt.backendErrors > 0
    },
    {
      key: 'api',
      label: a('tiles.api'),
      value: formatCount(tt.api),
      sub: [
        tt.apiErrors ? a('tiles.failed', { n: formatCount(tt.apiErrors) }) : '',
        tt.apiAvgMs !== null ? a('tiles.avgLatency', { ms: formatMs(tt.apiAvgMs) }) : ''
      ].filter(Boolean).join(' · ') || ' ',
      warn: tt.apiErrors > 0
    },
    {
      key: 'network',
      label: a('tiles.network'),
      value: formatCount(tt.network),
      sub: tt.networkErrors ? a('tiles.failed', { n: formatCount(tt.networkErrors) }) : ' ',
      warn: tt.networkErrors > 0
    }
  ]
})

// ---- the event list ----------------------------------------------------------------

const category = ref<ActivityCategory | null>(null)

const listWindow = computed(() => {
  const { bucketMs } = STATS_RANGE_CONFIG[props.range]
  if (props.pinnedIndex !== null) return bucketBounds(props.range, props.since, props.pinnedIndex)
  return { from: props.since, to: props.since + bucketMs * buckets.value }
})

/** What the charts counted in the listed window (to tell a sample from the whole). */
const counted = computed(() => {
  let n = 0
  const from = props.pinnedIndex ?? 0
  const to = props.pinnedIndex ?? buckets.value - 1
  for (const cells of activity.grid.value.values()) {
    for (let i = from; i <= to; i++) n += cells[i]?.n ?? 0
  }
  return n
})

function reloadEvents() {
  void activity.loadEvents(listWindow.value.from, listWindow.value.to, category.value)
}
watch(() => [listWindow.value.from, listWindow.value.to, category.value, props.lineageId] as const, reloadEvents, { immediate: true })
// A new series load may have just learned the server half exists (or does not).
watch(() => activity.available.value, (now, before) => { if (now && !before) reloadEvents() })

const pinnedLabel = computed(() => (props.pinnedIndex === null ? null : props.bucketLabel(props.pinnedIndex)))
</script>

<template>
  <div class="flex flex-col gap-3" data-testid="stats-activity">
    <!-- What the tab can and cannot see. -->
    <div
      v-if="!activity.available.value"
      class="rounded-md border border-dashed border-default px-3 py-2 text-[11px] text-dimmed"
      data-testid="activity-unavailable"
    >
      {{ activity.signedIn.value ? a('unavailable') : a('signedOut') }}
    </div>
    <div v-else-if="activity.error.value" class="rounded-md border border-error/40 px-3 py-2 text-[11px] text-error">
      {{ a('loadError', { message: activity.error.value }) }}
    </div>

    <!-- Summary for the range. Values in text ink; nothing here is a series colour. -->
    <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" :class="{ 'opacity-60': activity.loading.value }">
      <div v-for="tile in tiles" :key="tile.key" class="tile" :data-tile="tile.key">
        <span class="tile-label">{{ tile.label }}</span>
        <span class="tile-value">{{ tile.value }}</span>
        <span class="tile-sub" :class="{ 'text-error': tile.warn }">{{ tile.sub }}</span>
      </div>
    </div>

    <div class="chart-card" data-chart="spend">
      <span class="chart-title">{{ a('charts.spend') }}</span>
      <WidgetsActivityChart
        :series="spendSeries"
        :ariaLabel="a('chartAria.spend')"
        :format="fmtCredits"
        :error-buckets="aiErrors"
        :extra-rows="spendExtras"
        :bucket-label="bucketLabel"
        :active-index="activeIndex"
        :pinned-index="pinnedIndex"
        @hover="emit('hover', $event)"
        @pin="emit('pin', $event)"
      />
    </div>

    <div v-if="showBackend" class="chart-card" data-chart="backend">
      <span class="chart-title">{{ a('charts.backend') }}</span>
      <WidgetsActivityChart
        :series="backendSeries"
        :ariaLabel="a('chartAria.backend')"
        :format="fmtCount"
        :error-buckets="backendErrors"
        :extra-rows="backendExtras"
        :bucket-label="bucketLabel"
        :active-index="activeIndex"
        :pinned-index="pinnedIndex"
        @hover="emit('hover', $event)"
        @pin="emit('pin', $event)"
      />
    </div>

    <div v-if="showApi" class="chart-card" data-chart="api">
      <span class="chart-title">{{ a('charts.api') }}</span>
      <WidgetsActivityChart
        :series="apiSeries"
        :ariaLabel="a('chartAria.api')"
        :format="fmtCount"
        :error-buckets="apiErrorBuckets"
        :extra-rows="apiExtras"
        :bucket-label="bucketLabel"
        :active-index="activeIndex"
        :pinned-index="pinnedIndex"
        @hover="emit('hover', $event)"
        @pin="emit('pin', $event)"
      />
    </div>

    <div v-if="showNetwork" class="chart-card" data-chart="network">
      <span class="chart-title">{{ a('charts.network') }}</span>
      <WidgetsActivityChart
        :series="networkSeries"
        :ariaLabel="a('chartAria.network')"
        :format="fmtCount"
        :error-buckets="networkErrors"
        :extra-rows="networkExtras"
        :bucket-label="bucketLabel"
        :active-index="activeIndex"
        :pinned-index="pinnedIndex"
        @hover="emit('hover', $event)"
        @pin="emit('pin', $event)"
      />
    </div>

    <WidgetsActivityEventList
      v-model:category="category"
      :events="activity.events.value"
      :loading="activity.eventsLoading.value"
      :has-more="activity.hasMore.value"
      :bucket-label="pinnedLabel"
      :counted="counted"
      :load-run-log="activity.loadRunLog"
      :load-related="activity.loadRelated"
      @load-more="activity.loadMore()"
      @clear-bucket="emit('pin', null)"
    />
  </div>
</template>

<style scoped>
.tile {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  border: 1px solid var(--ui-border);
  border-radius: 0.5rem;
  padding: 6px 10px;
  background: color-mix(in srgb, var(--ui-bg-elevated) 40%, transparent);
}
.tile-label {
  font-size: 10px;
  font-weight: 500;
  color: var(--ui-text-muted);
}
.tile-value {
  font-size: 16px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--ui-text-highlighted);
  font-variant-numeric: tabular-nums;
}
.tile-sub {
  font-size: 10px;
  height: 14px;
  color: var(--ui-text-dimmed);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.chart-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border: 1px solid var(--ui-border);
  border-radius: 0.5rem;
  padding: 8px;
  background: color-mix(in srgb, var(--ui-bg-elevated) 25%, transparent);
}
.chart-title {
  font-size: 10px;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ui-text-dimmed);
}
</style>
