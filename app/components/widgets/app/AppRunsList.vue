<script setup lang="ts">
// The last runs of a deployment, newest first; a row expands into its logs.
// Monitor → Backends reuses it across the whole fleet: `source` names the backend a
// run came from (one list, many deployments) and `title` relabels the heading. The
// Backend tab puts it in a section card (`headless`) and shows the newest few (`limit`).
import type { AppRunRow } from '~/widgets/apps/api'
import { formatRelativeTime } from '~/utils/relativeTime'

const props = defineProps<{
  runs: AppRunRow[]
  /** Heading override (default: the Backend tab's "Runs"). */
  title?: string
  /** Which backend a run belongs to — shown before its name when given. */
  source?: (run: AppRunRow) => string | null | undefined
  /** The heading lives on a wrapping card — render the list alone. */
  headless?: boolean
  /** Show this many, with a "Show N more" toggle for the rest. */
  limit?: number
}>()

const { t } = useI18n({ useScope: 'global' })
const now = useNowTick()

const openId = ref<string | null>(null)

function toggle(id: string) {
  openId.value = openId.value === id ? null : id
}

function statusColor(status: AppRunRow['status']): 'success' | 'error' | 'warning' {
  if (status === 'ok') return 'success'
  if (status === 'timeout') return 'warning'
  return 'error'
}

function when(run: AppRunRow): string {
  return formatRelativeTime(run.started_at ?? run.finished_at, now.value, { now: t('widget.app.health.due'), coarsest: 'hour' })
}

const sorted = computed(() =>
  [...props.runs].sort((a, b) => Date.parse(b.started_at ?? '') - Date.parse(a.started_at ?? ''))
)

const expanded = ref(false)
const shown = computed(() =>
  props.limit && !expanded.value ? sorted.value.slice(0, props.limit) : sorted.value
)
const hiddenCount = computed(() => sorted.value.length - shown.value.length)
</script>

<template>
  <section class="flex flex-col gap-1.5">
    <h3 v-if="!headless" class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ title ?? t('widget.app.runs.title') }}</h3>
    <p v-if="!sorted.length" class="text-[11px] text-muted">{{ t('widget.app.runs.empty') }}</p>
    <div
      v-for="run in shown"
      :key="run.id"
      class="app-run overflow-hidden rounded-md border border-default"
      :data-run="run.id"
    >
      <button
        type="button"
        class="flex w-full min-w-0 items-center gap-2 px-2 py-1.5 text-left hover:bg-elevated"
        :aria-expanded="openId === run.id"
        @click="toggle(run.id)"
      >
        <UBadge size="sm" variant="subtle" :color="statusColor(run.status)" :label="run.status" />
        <span
          v-if="source && source(run)"
          class="app-run-source min-w-0 max-w-[40%] shrink truncate text-xs text-highlighted"
          :title="source(run) ?? undefined"
        >{{ source(run) }}</span>
        <span class="min-w-0 truncate font-mono text-xs">{{ run.name ?? run.trigger }}</span>
        <UBadge size="sm" variant="soft" color="neutral" :label="run.trigger" />
        <span class="ml-auto shrink-0 text-[11px] text-dimmed">
          <span v-if="typeof run.duration_ms === 'number'">{{ t('widget.app.runs.duration', { ms: run.duration_ms }) }} · </span>{{ when(run) }}
        </span>
      </button>
      <div v-if="openId === run.id" class="border-t border-default p-2">
        <p v-if="typeof run.wa_calls === 'number'" class="mb-1 text-[10px] text-dimmed">
          {{ t('widget.app.runs.calls', { n: run.wa_calls }) }}
        </p>
        <WidgetsAppRunLogs :logs="run.logs ?? []" :error="run.error" />
      </div>
    </div>
    <UButton
      v-if="hiddenCount > 0 || (expanded && limit && sorted.length > limit)"
      class="self-start"
      size="xs"
      color="neutral"
      variant="ghost"
      :icon="expanded ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
      :label="expanded ? t('widget.app.runs.showLess') : t('widget.app.runs.showMore', { n: hiddenCount })"
      @click="expanded = !expanded"
    />
  </section>
</template>
