<script setup lang="ts">
// The crew a `run_agents` step directs, shown in the main chat: one header (goal,
// progress, the parallelism, the spend) and one row per sub-agent session on a shared
// time axis, so overlapping bars show the agents working at the same time. A row opens
// that lane's full session (CopilotCrewSession). When the panel is wide (expanded to
// fullscreen) the rows become a grid of live mini-sessions — container queries, so a
// narrow panel keeps rows.
//
// One 1 Hz clock, only while a lane is still going and the tab is visible: idle
// animation behind a closed panel was this app's lag source once already.
import type { CopilotCrewLane, CopilotEvent } from '~/copilot/copilotTypes'
import { crewTotals, formatCrewDuration } from '~/crew/crewSummary'
import { isLaneSettled } from '~/crew/crewTypes'

type ToolEvent = Extract<CopilotEvent, { type: 'tool' }>

const props = defineProps<{ event: ToolEvent }>()
const { t } = useI18n({ useScope: 'global' })

const crew = computed(() => props.event.crew)
const lanes = computed<CopilotCrewLane[]>(() => crew.value?.lanes ?? [])
const running = computed(() => lanes.value.some((l) => !isLaneSettled(l.status)))

// ── The clock ─────────────────────────────────────────────────────────────
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | null = null
const visible = ref(typeof document === 'undefined' ? true : document.visibilityState !== 'hidden')
function onVisibility() {
  visible.value = document.visibilityState !== 'hidden'
}
function syncClock() {
  const want = running.value && visible.value
  if (want && !timer) {
    now.value = Date.now()
    timer = setInterval(() => {
      now.value = Date.now()
    }, 1000)
  } else if (!want && timer) {
    clearInterval(timer)
    timer = null
    now.value = Date.now()
  }
}
onMounted(() => {
  document.addEventListener('visibilitychange', onVisibility)
  syncClock()
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibility)
  if (timer) clearInterval(timer)
})
watch([running, visible], syncClock)

const totals = computed(() => crewTotals(crew.value, lanes.value, now.value))
const crewStart = computed(() => {
  const starts = lanes.value.map((l) => l.startedAt).filter((v): v is number => typeof v === 'number')
  return starts.length ? Math.min(...starts) : (crew.value?.startedAt ?? now.value)
})

const nf = new Intl.NumberFormat()
const spend = computed(() => {
  const credits = totals.value.credits
  if (typeof credits === 'number') return t('copilot.crew.credits', { count: credits, n: nf.format(credits) })
  const out = totals.value.usage.outputTokens
  return out ? t('copilot.crew.tokens', { count: out, n: nf.format(out) }) : ''
})

/** "6 agents · 9m 40s of work in 1m 52s · 5 widgets · 1,240 credits" */
const summary = computed(() => {
  const parts = [
    t('copilot.crew.agents', { count: totals.value.count }),
    t('copilot.crew.workInWall', { work: formatCrewDuration(totals.value.workMs), wall: formatCrewDuration(totals.value.wallMs) })
  ]
  if (totals.value.widgets.length) parts.push(t('copilot.crew.widgets', { count: totals.value.widgets.length }))
  if (totals.value.failed) parts.push(t('copilot.crew.failedCount', { count: totals.value.failed }))
  if (spend.value) parts.push(spend.value)
  return parts.join(' · ')
})

// Folded once the whole crew settled (and when a settled crew is opened from history);
// the user can unfold it to read the lanes again.
const folded = ref(!running.value)
watch(running, (r, was) => {
  if (was && !r) folded.value = true
})

const openLaneId = ref<string | null>(null)
const openLane = computed(() => lanes.value.find((l) => l.id === openLaneId.value) ?? null)
</script>

<template>
  <div
    v-if="crew"
    class="copilot-crew @container overflow-hidden rounded-md border text-xs"
    :class="event.status === 'error' && !running ? 'border-error/40 bg-error/5' : 'border-default bg-elevated/50'"
  >
    <!-- Header -->
    <button
      type="button"
      class="flex w-full items-center gap-2 px-2 py-1.5 text-left transition-colors hover:bg-elevated"
      :aria-expanded="!folded"
      @click="folded = !folded"
    >
      <UIcon name="i-lucide-users" class="size-3.5 shrink-0 text-primary" />
      <span class="font-mono font-medium text-highlighted">{{ t('copilot.crew.title') }}</span>
      <span v-if="crew.title" class="min-w-0 truncate text-toned">{{ crew.title }}</span>
      <span class="flex-1" />
      <span v-if="running" class="shrink-0 font-mono text-[10px] text-muted">
        {{ t('copilot.crew.progress', { done: totals.settled, total: totals.count }) }} · {{ formatCrewDuration(totals.wallMs) }}
      </span>
      <span v-else-if="spend" class="shrink-0 font-mono text-[10px] text-dimmed">{{ spend }}</span>
      <UIcon v-if="running" name="i-lucide-loader-2" class="size-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none" :aria-label="t('copilot.stepRunning')" />
      <UIcon v-else :name="folded ? 'i-lucide-chevron-right' : 'i-lucide-chevron-down'" class="size-3.5 shrink-0 text-muted" />
    </button>

    <!-- Folded: one line -->
    <p v-if="folded && !running" class="border-t border-default/60 px-2 py-1.5 text-[11px] text-muted">
      {{ summary }}
    </p>

    <div v-else class="border-t border-default/60">
      <!-- Running summary strip -->
      <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-2 pt-1.5 text-[10px] text-dimmed">
        <span>{{ t('copilot.crew.agents', { count: totals.count }) }}</span>
        <span v-if="totals.working">{{ t('copilot.crew.workingCount', { count: totals.working }) }}</span>
        <span v-if="totals.waiting">{{ t('copilot.crew.waitingCount', { count: totals.waiting }) }}</span>
        <span v-if="totals.failed" class="text-error">{{ t('copilot.crew.failedCount', { count: totals.failed }) }}</span>
        <span v-if="totals.workMs > 0">{{ t('copilot.crew.workInWall', { work: formatCrewDuration(totals.workMs), wall: formatCrewDuration(totals.wallMs) }) }}</span>
        <span v-if="spend">{{ spend }}</span>
      </div>

      <!-- Lanes: rows in a narrow panel, a grid of mini-sessions when wide -->
      <ul class="grid grid-cols-1 gap-1 p-1.5 @3xl:grid-cols-2 @6xl:grid-cols-4">
        <li v-for="lane in lanes" :key="lane.id" class="min-w-0">
          <CopilotCrewLane
            :lane="lane"
            :crew-start="crewStart"
            :wall-ms="totals.wallMs"
            :now="now"
            @open="openLaneId = lane.id"
          />
        </li>
      </ul>
    </div>

    <CopilotCrewSession
      :lane="openLane"
      :now="now"
      @close="openLaneId = null"
    />
  </div>
</template>
