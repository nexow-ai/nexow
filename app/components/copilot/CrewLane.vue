<script setup lang="ts">
// One sub-agent session on the crew board: number, title, status, the current step,
// a bar on the crew's shared time axis, widget chips, elapsed time and spend — and Stop.
// In a wide board (the grid of mini-sessions) it also shows the tail of the lane's own
// timeline. Clicking the row opens the full session.
import type { CopilotCrewLane, CopilotEvent } from '~/copilot/copilotTypes'
import { formatCrewDuration, laneElapsedMs, laneSpan } from '~/crew/crewSummary'
import { isLaneSettled } from '~/crew/crewTypes'

const props = defineProps<{
  lane: CopilotCrewLane
  crewStart: number
  wallMs: number
  now: number
}>()
const emit = defineEmits<{ open: [] }>()
const { t } = useI18n({ useScope: 'global' })
const { stopCrewLane } = useCopilot()
const dashboards = useDashboards()

const settled = computed(() => isLaneSettled(props.lane.status))
const span = computed(() => laneSpan(props.lane, props.crewStart, props.wallMs, props.now))
const elapsed = computed(() => formatCrewDuration(laneElapsedMs(props.lane, props.now)))

const statusClass = computed(() => {
  switch (props.lane.status) {
    case 'working': return 'bg-primary'
    case 'done': return 'bg-success'
    case 'failed': return 'bg-error'
    case 'stopped': return 'bg-warning'
    default: return 'bg-dimmed'
  }
})
const barClass = computed(() => {
  switch (props.lane.status) {
    case 'done': return 'bg-success/50'
    case 'failed': return 'bg-error/50'
    case 'stopped': return 'bg-warning/50'
    default: return 'bg-primary/60'
  }
})

const line = computed(() => {
  if (props.lane.status === 'waiting') return t('copilot.crew.waitingLine')
  if (props.lane.status === 'failed') return props.lane.error || t('copilot.crew.status.failed')
  if (props.lane.status === 'stopped') return t('copilot.crew.stoppedLine')
  if (props.lane.status === 'done') return firstLine(props.lane.report) || t('copilot.crew.status.done')
  return props.lane.live || t('copilot.crew.startingLine')
})

function firstLine(text?: string): string {
  const l = (text ?? '').split('\n').map((x) => x.trim()).find((x) => x && !/^(RESULT|WIDGETS|OPEN ISSUES):?$/i.test(x)) ?? ''
  return l.replace(/^RESULT:\s*/i, '')
}

const nf = new Intl.NumberFormat()
const spend = computed(() => {
  if (typeof props.lane.credits === 'number') return t('copilot.crew.credits', { count: props.lane.credits, n: nf.format(props.lane.credits) })
  const out = props.lane.usage?.outputTokens ?? 0
  return out ? t('copilot.crew.tokens', { count: out, n: nf.format(out) }) : ''
})

/** The last few steps, for the wide board's mini-session. */
const tail = computed(() => {
  const evs = (props.lane.events ?? []).filter((e) => e.type === 'tool' || e.type === 'search' || (e.type === 'text' && e.text.trim()))
  return evs.slice(-3).map((e: CopilotEvent) => {
    if (e.type === 'tool') return { id: e.id, icon: 'i-lucide-terminal', text: e.title, status: e.status }
    if (e.type === 'search') return { id: e.id, icon: 'i-lucide-globe', text: e.query ?? t('copilot.searching'), status: e.status }
    return { id: e.id, icon: 'i-lucide-file-text', text: e.type === 'text' ? e.text.trim().split('\n').at(-1) ?? '' : '', status: 'done' as const }
  })
})

const stopping = ref(false)
async function stop() {
  if (stopping.value || settled.value) return
  stopping.value = true
  const ok = await stopCrewLane(props.lane.id).catch(() => false)
  if (!ok) stopping.value = false
}

/** Jump to the widget the lane built, on whatever screen it landed. */
function focusWidget(id: string) {
  const board = dashboards.dashboards.value.find((d) => d.widgets.some((w) => w.id === id))
  if (board) dashboards.focusWidget(board.id, id)
}
</script>

<template>
  <div
    class="group flex h-full min-w-0 flex-col gap-1 rounded border border-default/70 bg-default/60 px-1.5 py-1 transition-colors hover:border-default hover:bg-default"
    :data-lane-status="lane.status"
  >
    <div class="flex items-center gap-1.5">
      <button
        type="button"
        class="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        :aria-label="t('copilot.crew.open', { title: lane.title })"
        @click="emit('open')"
      >
        <span class="flex size-4 shrink-0 items-center justify-center rounded bg-elevated font-mono text-[9px] text-toned">{{ lane.index + 1 }}</span>
        <span class="relative flex size-1.5 shrink-0" :title="t(`copilot.crew.status.${lane.status}`)">
          <span v-if="lane.status === 'working'" class="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-60 motion-reduce:animate-none" />
          <span class="relative inline-flex size-1.5 rounded-full" :class="statusClass" />
        </span>
        <span class="min-w-0 truncate font-medium text-highlighted">{{ lane.title }}</span>
      </button>
      <span class="shrink-0 font-mono text-[10px] text-dimmed">{{ elapsed }}</span>
      <UTooltip v-if="!settled" :text="t('copilot.crew.stop')">
        <UButton
          icon="i-lucide-square"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :loading="stopping"
          :aria-label="t('copilot.crew.stop')"
          :ui="{ base: 'p-0.5', leadingIcon: 'size-3' }"
          @click.stop="stop"
        />
      </UTooltip>
    </div>

    <!-- The lane on the crew's shared clock -->
    <div class="relative h-1 overflow-hidden rounded-full bg-elevated" aria-hidden="true">
      <span
        class="absolute inset-y-0 rounded-full transition-[left,width] duration-700 ease-out motion-reduce:transition-none"
        :class="barClass"
        :style="{ left: `${span.left * 100}%`, width: `${Math.max(span.width * 100, lane.startedAt ? 1.5 : 0)}%` }"
      />
    </div>

    <button type="button" class="block w-full min-w-0 truncate text-left font-mono text-[10.5px] text-muted" @click="emit('open')">
      {{ line }}
    </button>

    <!-- Wide board: the tail of the lane's own session -->
    <ul v-if="tail.length" class="hidden space-y-0.5 border-t border-default/50 pt-1 @3xl:block">
      <li v-for="row in tail" :key="row.id" class="flex items-center gap-1 text-[10px] text-dimmed">
        <UIcon :name="row.icon" class="size-3 shrink-0" />
        <span class="min-w-0 flex-1 truncate font-mono">{{ row.text }}</span>
        <UIcon v-if="row.status === 'running'" name="i-lucide-loader-2" class="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
      </li>
    </ul>

    <div v-if="lane.widgets?.length || lane.toolCount || spend" class="flex flex-wrap items-center gap-1 text-[10px] text-dimmed">
      <button
        v-for="w in lane.widgets ?? []"
        :key="w.id"
        type="button"
        class="inline-flex max-w-[12rem] items-center gap-0.5 rounded-full border border-default px-1.5 py-px text-toned hover:border-primary/60 hover:text-highlighted"
        :title="t('copilot.crew.focusWidget')"
        @click.stop="focusWidget(w.id)"
      >
        <UIcon name="i-lucide-layout-dashboard" class="size-2.5 shrink-0" />
        <span class="truncate">{{ w.title || w.id.slice(0, 8) }}</span>
      </button>
      <span v-if="lane.toolCount">{{ t('copilot.crew.toolCount', { count: lane.toolCount }) }}</span>
      <span v-if="spend">{{ spend }}</span>
    </div>
  </div>
</template>
