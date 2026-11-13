<script setup lang="ts">
// The events behind a picked chart node (or the whole range): newest first, one row each,
// expandable into ActivityEventDetail. Category chips narrow the list; "Load more" pages
// on (created_at, id). Busy minutes keep a SAMPLE of their events (0206 caps detail rows per
// minute), so the list can be shorter than the chart's count — the note says so.
import { computed, ref } from 'vue'
import type { ActivityCategory, WidgetActivityEvent } from '~/widgets/stats/activityKinds'
import { eventTokens } from '~/widgets/stats/activity'
import { formatCount, formatMs } from '~/widgets/stats/chartMath'
import type { ActivityRunLog } from '~/composables/widgets/useWidgetActivity'

const props = defineProps<{
  events: WidgetActivityEvent[]
  loading: boolean
  hasMore: boolean
  /** The header: the picked bucket's time, or null for the whole range. */
  bucketLabel: string | null
  category: ActivityCategory | null
  /** Events the charts counted in this window (to say when the list is a sample). */
  counted: number
  loadRunLog: (invocationId: string) => Promise<ActivityRunLog | null>
  loadRelated: (event: WidgetActivityEvent) => Promise<WidgetActivityEvent[]>
}>()

const emit = defineEmits<{
  'update:category': [ActivityCategory | null]
  'load-more': []
  'clear-bucket': []
}>()

const { t } = useI18n({ useScope: 'global' })
const open = ref<string | null>(null)

const chips = computed(() => ([
  { value: null, label: t('widget.stats.activity.feed.all') },
  { value: 'ai', label: t('widget.stats.activity.categories.ai') },
  { value: 'backend', label: t('widget.stats.activity.categories.backend') },
  { value: 'api', label: t('widget.stats.activity.categories.api') },
  { value: 'network', label: t('widget.stats.activity.categories.network') },
  { value: 'compute', label: t('widget.stats.activity.categories.compute') },
  { value: 'lifecycle', label: t('widget.stats.activity.categories.lifecycle') }
] as { value: ActivityCategory | null; label: string }[]))

const CATEGORY_ICON: Record<ActivityCategory, string> = {
  ai: 'i-lucide-sparkles',
  backend: 'i-lucide-server',
  api: 'i-lucide-globe',
  network: 'i-lucide-arrow-down-up',
  compute: 'i-lucide-monitor',
  lifecycle: 'i-lucide-rocket'
}

const sampled = computed(() => !props.hasMore && !props.loading && props.category === null && props.counted > props.events.length)

function kindLabel(e: WidgetActivityEvent): string {
  const key = `widget.stats.activity.kinds.${e.kind}`
  const label = t(key)
  return label === key ? e.kind : label
}

function when(e: WidgetActivityEvent): string {
  const d = new Date(e.created_at)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** The one number that matters for this kind of row. */
function metric(e: WidgetActivityEvent): string {
  if (e.category === 'compute') return t('widget.stats.activity.creditsShort', { n: formatCount(e.credits) })
  if (e.category === 'network' && e.kind === 'stream') {
    const ticks = typeof e.details?.ticks === 'number' ? e.details.ticks : 0
    return t('widget.stats.activity.ticksShort', { n: formatCount(ticks) })
  }
  if (e.category === 'ai') {
    const tok = eventTokens(e)
    const credits = e.credits > 0 ? t('widget.stats.activity.creditsShort', { n: formatCount(e.credits) }) : ''
    const tokens = tok > 0 ? t('widget.stats.activity.tokensShort', { n: formatCount(tok) }) : ''
    return [credits, tokens].filter(Boolean).join(' · ')
  }
  const parts: string[] = []
  if (e.http_status) parts.push(String(e.http_status))
  if (e.duration_ms !== null) parts.push(formatMs(e.duration_ms))
  return parts.join(' · ')
}

function statusClass(e: WidgetActivityEvent): string {
  if (e.status === 'ok') return 'text-success'
  if (e.status === 'refused') return 'text-warning'
  return 'text-error'
}

function toggle(id: string) {
  open.value = open.value === id ? null : id
}
</script>

<template>
  <section class="flex flex-col gap-2" data-testid="activity-events">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-1.5 text-xs font-medium text-highlighted">
        <span class="truncate">{{ bucketLabel ? t('widget.stats.activity.feed.bucket', { when: bucketLabel }) : t('widget.stats.activity.feed.allRange') }}</span>
        <UButton
          v-if="bucketLabel"
          size="xs"
          variant="link"
          color="neutral"
          class="px-0"
          :label="t('widget.stats.activity.feed.clear')"
          @click="emit('clear-bucket')"
        />
      </div>
      <div class="flex flex-wrap gap-1" role="group" :aria-label="t('widget.stats.activity.feed.filter')">
        <button
          v-for="chip in chips"
          :key="chip.value ?? 'all'"
          type="button"
          class="chip"
          :class="{ 'chip--on': category === chip.value }"
          :aria-pressed="category === chip.value"
          @click="emit('update:category', chip.value)"
        >
          {{ chip.label }}
        </button>
      </div>
    </div>

    <ul v-if="events.length" class="flex flex-col divide-y divide-default rounded-md border border-default">
      <li v-for="e in events" :key="e.id" :data-event="e.id">
        <button
          type="button"
          class="flex w-full min-w-0 items-center gap-2 px-2 py-1.5 text-left text-[11px] hover:bg-elevated/60"
          :aria-expanded="open === e.id"
          @click="toggle(e.id)"
        >
          <UIcon :name="CATEGORY_ICON[e.category]" class="size-3.5 shrink-0 text-dimmed" />
          <span class="shrink-0 font-medium text-highlighted">{{ kindLabel(e) }}</span>
          <span v-if="e.name" class="min-w-0 truncate font-mono text-muted">{{ e.name }}</span>
          <span v-else-if="e.summary" class="min-w-0 truncate text-muted">{{ e.summary }}</span>
          <span class="ml-auto shrink-0 tabular-nums text-muted">{{ metric(e) }}</span>
          <span class="shrink-0 text-[10px] font-medium uppercase" :class="statusClass(e)">{{ t(`widget.stats.activity.status.${e.status}`) }}</span>
          <span class="hidden shrink-0 tabular-nums text-dimmed sm:inline">{{ when(e) }}</span>
          <UIcon :name="open === e.id ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-3 shrink-0 text-dimmed" />
        </button>
        <WidgetsActivityEventDetail
          v-if="open === e.id"
          :event="e"
          :load-run-log="loadRunLog"
          :load-related="loadRelated"
          class="border-t border-default"
        />
      </li>
    </ul>
    <div v-else-if="!loading" class="flex h-16 items-center justify-center rounded-md border border-dashed border-default px-4 text-center text-xs text-dimmed">
      {{ t('widget.stats.activity.feed.empty') }}
    </div>

    <div class="flex items-center justify-between gap-2">
      <span v-if="sampled" class="text-[10px] text-dimmed">{{ t('widget.stats.activity.feed.sampled', { shown: formatCount(events.length), n: formatCount(counted) }) }}</span>
      <span v-else />
      <UButton
        v-if="hasMore"
        size="xs"
        variant="soft"
        color="neutral"
        :loading="loading"
        :label="t('widget.stats.activity.feed.loadMore')"
        @click="emit('load-more')"
      />
    </div>
  </section>
</template>

<style scoped>
.chip {
  font-size: 10px;
  line-height: 1;
  padding: 4px 8px;
  border-radius: 9999px;
  border: 1px solid var(--ui-border);
  color: var(--ui-text-muted);
}
.chip:hover {
  background: var(--ui-bg-elevated);
}
.chip--on {
  background: var(--ui-bg-inverted);
  border-color: var(--ui-bg-inverted);
  color: var(--ui-text-inverted);
}
.chip:focus-visible {
  outline: 2px solid var(--ui-border-accented);
  outline-offset: 1px;
}
</style>
