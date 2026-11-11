<script setup lang="ts">
// The team board: agents that ran IN PARALLEL, one row each on a shared clock, so bars that
// overlap show the parallelism directly. A strip above says where the whole build stands.
// While it runs the board is open and its clock ticks; once settled it folds to one line
// ("4 agents · 2m 14s of work in 38s · 6 files").
//
// The clock runs ONLY while an agent works and the page is visible, and nothing here animates
// on a settled board: idle animation behind closed panels was this app's main lag source.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { TaskItem, TeamItem } from '~/widgets/chatTranscript'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import { formatDuration, formatTokens } from '~/codegen/usage'
import { useChatExpansion } from '~/composables/widgets/useWidgetChatExpansion'

const props = defineProps<{
  id: string
  tasks: TaskItem[]
  plan?: TeamItem['plan']
  /** The whole turn, for the stages after the agents. */
  timeline?: readonly WidgetTurnEvent[]
  /** The turn is still running. */
  pending?: boolean
  /** Where the deploy of this turn's backend stands. Absent: there is none to speak of. */
  deployState?: 'idle' | 'working' | 'done' | 'failed'
  streamedCode?: string
  streamPath?: string
  /** The widget being built — what a lane's Stop is addressed to. */
  widgetId?: string
}>()

const { t } = useI18n({ useScope: 'global' })
const expansion = useChatExpansion()

const taskById = computed(() => new Map(props.tasks.map((x) => [x.agent.id, x])))
/** Planned agents come first, in plan order, waiting until they start. */
const lanes = computed(() => {
  const planned = (props.plan?.agents ?? []).map((a) => ({ key: `agent:${a.id}`, title: a.title, files: a.files, task: taskById.value.get(`agent:${a.id}`) ?? null }))
  const known = new Set(planned.map((l) => l.key))
  const others = props.tasks.filter((x) => !known.has(x.agent.id)).map((x) => ({ key: x.agent.id, title: x.agent.title ?? '', files: x.agent.files ?? [], task: x as TaskItem | null }))
  return [...planned, ...others]
})

const total = computed(() => lanes.value.length)
const working = computed(() => props.tasks.filter((x) => x.agent.status === 'working').length)
const failed = computed(() => props.tasks.filter((x) => x.agent.status === 'failed').length)
const waiting = computed(() => lanes.value.filter((l) => !l.task).length)
const finished = computed(() => total.value - working.value - waiting.value)
const live = computed(() => working.value > 0 || (!!props.pending && waiting.value > 0))
const tokens = computed(() => props.tasks.reduce((n, x) => n + (x.agent.tokens ?? 0), 0))
const files = computed(() => {
  const set = new Set<string>()
  for (const x of props.tasks) {
    for (const tool of x.tools) {
      if (tool.status === 'done' && (tool.name === 'write_file' || tool.name === 'edit_file') && typeof tool.input?.path === 'string') set.add(tool.input.path)
    }
  }
  return set.size
})

// ── The clock ───────────────────────────────────────────────────────────────
const now = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null
function stopTicker(): void {
  if (ticker) clearInterval(ticker)
  ticker = null
}
watch(live, (on) => {
  stopTicker()
  if (!on || typeof window === 'undefined') return
  now.value = Date.now()
  ticker = setInterval(() => {
    if (document.visibilityState === 'visible') now.value = Date.now()
  }, 1000)
}, { immediate: true })
onBeforeUnmount(stopTicker)

const startOf = (x: TaskItem): number | null => x.agent.startedAt ?? null
const endOf = (x: TaskItem): number => {
  const start = startOf(x) ?? now.value
  return x.agent.status === 'working' ? now.value : start + (x.agent.ms ?? 0)
}
const origin = computed(() => {
  const starts = props.tasks.map(startOf).filter((v): v is number => typeof v === 'number')
  if (props.plan?.at) starts.push(props.plan.at)
  return starts.length ? Math.min(...starts) : now.value
})
const horizon = computed(() => {
  const ends = props.tasks.map(endOf)
  return Math.max(origin.value + 1000, ...ends, ...(live.value ? [now.value] : []))
})
const wallMs = computed(() => Math.max(0, horizon.value - origin.value))
/** Sum of the lanes' own times, against the wall: what running them together bought. */
const workMs = computed(() => props.tasks.reduce((n, x) => n + Math.max(0, endOf(x) - (startOf(x) ?? endOf(x))), 0))

const ticks = computed(() => {
  const seconds = wallMs.value / 1000
  const step = [5, 10, 15, 30, 60, 120, 300, 600].find((s) => seconds / s <= 4) ?? 1200
  const out: { label: string; left: number }[] = []
  for (let s = 0; s <= seconds; s += step) out.push({ label: s < 60 ? `${s}s` : `${Math.round(s / 60)}m`, left: (s / seconds) * 100 })
  return out
})

/** A settled board folds; the reader can open it again. */
const foldable = computed(() => !live.value && !props.pending)
const expanded = computed(() => !foldable.value || expansion.isOpen(props.id, false))
function toggle(): void {
  if (foldable.value) expansion.toggle(props.id, false)
}
/** A turn stored before lanes stamped their start has nothing to place on an axis. */
const timed = computed(() => props.tasks.some((x) => startOf(x) !== null) || !!props.plan)

const summary = computed(() => {
  const parts = [t('widget.chat.cli.team.agents', { count: total.value }, total.value)]
  if (workMs.value > wallMs.value + 1000) parts.push(t('widget.chat.cli.team.workIn', { work: formatDuration(workMs.value), wall: formatDuration(wallMs.value) }))
  else if (wallMs.value) parts.push(formatDuration(wallMs.value))
  if (failed.value) parts.push(t('widget.chat.cli.team.failed', { count: failed.value }, failed.value))
  if (files.value) parts.push(t('widget.chat.cli.task.filesWritten', { count: files.value }, files.value))
  if (tokens.value) parts.push(t('widget.chat.tokensUsed', { count: formatTokens(tokens.value) }))
  return parts.join(' · ')
})
const clock = computed(() => (live.value ? formatDuration(wallMs.value) : ''))
const progress = computed(() => t('widget.chat.cli.team.progress', { done: finished.value, total: total.value }))
const tone = computed(() => (live.value ? 'wc-bullet--run' : failed.value ? 'wc-bullet--err' : 'wc-bullet--ok'))

// ── Stages ──────────────────────────────────────────────────────────────────
type StageState = 'idle' | 'working' | 'done' | 'failed'
const stages = computed(() => {
  const rows = props.timeline ?? []
  const verifier = rows.find((e): e is Extract<WidgetTurnEvent, { type: 'agent' }> => e.type === 'agent' && e.role === 'verifier')
  const agents: StageState = live.value ? 'working' : failed.value && !finished.value ? 'failed' : 'done'
  const wire: StageState = live.value ? 'idle' : props.pending && !verifier ? 'working' : 'done'
  const verify: StageState = !verifier ? 'idle' : verifier.status === 'working' ? 'working' : (verifier.issues ?? 0) > 0 && !props.pending ? 'failed' : 'done'
  return [
    ...(props.plan ? [{ key: 'plan', state: 'done' as StageState }] : []),
    { key: 'agents', state: agents },
    { key: 'wire', state: wire },
    { key: 'verify', state: verify },
    ...(props.deployState ? [{ key: 'deploy', state: props.deployState as StageState }] : [])
  ]
})
</script>

<template>
  <div class="wc-row wc-row--team wc-board" :data-event-id="id" :data-working="working">
    <button type="button" class="wc-board-head" :aria-expanded="expanded" :disabled="!foldable" @click="toggle">
      <span class="wc-bullet" :class="tone" aria-hidden="true"><WidgetsChatWorkingMark v-if="live" size="xs" /><template v-else>⏺</template></span>
      <span class="wc-head-text">
        <span class="wc-tool-name">{{ plan?.title || t('widget.chat.cli.team.title') }}</span>
        <span class="wc-dim"> · {{ expanded ? t('widget.chat.cli.team.parallel', { count: total }, total) : summary }}</span>
      </span>
      <span v-if="live" class="wc-board-clock">{{ clock }} · {{ progress }}</span>
    </button>

    <template v-if="expanded">
      <div class="wc-board-stages">
        <span v-for="s in stages" :key="s.key" class="wc-stage" :data-state="s.state">
          <span class="wc-stage-dot" aria-hidden="true" />{{ t(`widget.chat.cli.team.stage.${s.key}`) }}
        </span>
      </div>
      <div v-if="timed" class="wc-board-axis" aria-hidden="true">
        <span v-for="tick in ticks" :key="tick.label" class="wc-board-tick" :style="{ left: `${tick.left}%` }">{{ tick.label }}</span>
      </div>
      <div class="wc-lanes" role="list">
        <WidgetsChatAgentLane
          v-for="lane in lanes"
          :key="lane.key"
          :lane-key="lane.key"
          :title="lane.title"
          :files="lane.files"
          :task="lane.task"
          :origin="origin"
          :horizon="horizon"
          :now="now"
          :streamed-code="streamedCode"
          :stream-path="streamPath"
          :widget-id="widgetId"
          :stoppable="pending"
        />
      </div>
      <p v-if="foldable" class="wc-result wc-result--muted">{{ summary }}</p>
    </template>
  </div>
</template>
