<script setup lang="ts">
// One agent's row on the team board: its name, its bar on the board's shared clock (split
// into what it spent the time on), the file it is on, and what it is doing right now.
// Clicking opens the agent's full log.
import { computed, ref } from 'vue'
import { notify } from '~/utils/notify'
import type { TaskItem } from '~/widgets/chatTranscript'
import { laneSegments, toolTitle } from '~/widgets/chatTranscript'
import { formatDuration } from '~/codegen/usage'
import { creditsFor } from '~/codegen/credits'
import { useChatExpansion } from '~/composables/widgets/useWidgetChatExpansion'
import { stopBuildLane } from '~/composables/widgets/useWidgetBuildJobs'

const props = defineProps<{
  laneKey: string
  title: string
  files: readonly string[]
  /** Null until the agent starts (a planned agent waiting its turn). */
  task: TaskItem | null
  origin: number
  horizon: number
  now: number
  streamedCode?: string
  streamPath?: string
  /** The widget whose build this is — what a Stop is addressed to. */
  widgetId?: string
  /** The turn is still running here, so a working agent can be stopped. */
  stoppable?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const expansion = useChatExpansion()
const open = computed(() => expansion.isOpen(props.laneKey, false))

const agent = computed(() => props.task?.agent ?? null)
const status = computed(() => agent.value?.status ?? 'waiting')
const working = computed(() => status.value === 'working')
const start = computed(() => agent.value?.startedAt ?? null)
const end = computed(() => {
  if (!agent.value || start.value === null) return null
  return working.value ? props.now : start.value + (agent.value.ms ?? 0)
})

const span = computed(() => Math.max(1, props.horizon - props.origin))
const barStyle = computed(() => {
  if (start.value === null || end.value === null) return { display: 'none' }
  return {
    left: `${((start.value - props.origin) / span.value) * 100}%`,
    width: `${Math.max(0.5, ((end.value - start.value) / span.value) * 100)}%`
  }
})
const segments = computed(() => {
  if (start.value === null || end.value === null || !props.task) return []
  const whole = Math.max(1, end.value - start.value)
  return laneSegments(props.task.rows, end.value).map((s) => ({
    kind: s.kind,
    width: `${((s.to - s.from) / whole) * 100}%`,
    label: t(`widget.chat.cli.team.segment.${s.kind}`)
  }))
})

/** The file this lane is on, and how many lines of it are down. */
const written = computed(() => {
  const out = new Map<string, number | undefined>()
  for (const tool of props.task?.tools ?? []) {
    if (tool.status !== 'done' || (tool.name !== 'write_file' && tool.name !== 'edit_file')) continue
    const path = typeof tool.input?.path === 'string' ? tool.input.path : ''
    if (path) out.set(path, tool.meta?.lines ?? out.get(path))
  }
  return out
})
const currentFile = computed(() => {
  const liveNow = agent.value?.live
  if (liveNow?.path) return { path: liveNow.path, lines: liveNow.lines }
  const paths = [...written.value.keys()]
  const path = paths[paths.length - 1] ?? props.files[0]
  return path ? { path, lines: written.value.get(path) } : null
})
const moreFiles = computed(() => Math.max(0, Math.max(written.value.size, props.files.length) - 1))
/** The file's own name: a whole path would push its line count out of the column. */
const fileText = computed(() => {
  const file = currentFile.value
  if (!file) return ''
  const parts = [file.path.split('/').pop() ?? '']
  if (file.lines) parts.push(t('widget.chat.cli.team.lines', { count: file.lines }))
  if (moreFiles.value) parts.push(`· ${moreFiles.value + 1} files`)
  return parts.join(' ')
})

const elapsed = computed(() => {
  if (status.value === 'waiting') return t('widget.chat.cli.team.waiting')
  if (start.value === null || end.value === null) return agent.value?.ms ? formatDuration(agent.value.ms) : ''
  return formatDuration(end.value - start.value)
})

/** What it is doing now: the line it is writing, else its latest thought or tool call. */
const liveLine = computed(() => {
  if (!working.value) return null
  const code = agent.value?.live?.line
  if (code) return { code: true, text: code }
  const rows = props.task?.rows ?? []
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!
    if (r.type === 'text' || r.type === 'thinking') {
      const line = r.text.split('\n').map((l) => l.trim()).filter(Boolean).pop()
      if (line) return { code: false, text: line.length > 140 ? `${line.slice(0, 139)}…` : line }
    }
    if (r.type === 'tool') {
      const { name, arg } = toolTitle(r)
      return { code: false, text: arg ? `${name}(${arg})` : name }
    }
  }
  return { code: false, text: t('widget.chat.cli.team.thinking') }
})

const tone = computed(() => {
  if (status.value === 'failed') return 'wc-bullet--err'
  if (status.value === 'done') return 'wc-bullet--ok'
  if (status.value === 'stopped') return 'wc-bullet--stop'
  return 'wc-bullet--run'
})

// ── Spend + timing (a finished lane) ────────────────────────────────────────
const { mode } = useApiKey()
const spend = computed(() => {
  const a = agent.value
  if (!a?.usage) return ''
  // Credits are what the platform charges; on the user's own key there are none.
  if (mode.value === 'platform' && a.model) {
    const credits = creditsFor(a.usage, a.model)
    return credits ? t('widget.chat.cli.team.credits', { n: credits.toLocaleString() }, credits) : ''
  }
  return ''
})
/** The row's tooltip: what the agent cost and how fast it started. */
const details = computed(() => {
  const a = agent.value
  if (!a) return ''
  const parts: string[] = []
  if (typeof a.firstByteMs === 'number') parts.push(t('widget.chat.cli.team.firstByte', { time: formatDuration(a.firstByteMs) }))
  if (a.rounds) parts.push(t('widget.chat.cli.team.rounds', { count: a.rounds }, a.rounds))
  if (a.usage) parts.push(t('widget.chat.cli.team.tokensInOut', { input: a.usage.inputTokens.toLocaleString(), output: a.usage.outputTokens.toLocaleString() }))
  if (spend.value) parts.push(spend.value)
  return parts.join(' · ')
})

// ── Stop this one agent ─────────────────────────────────────────────────────
/** The lane id the runner knows (the event id is `agent:<lane>`). */
const laneId = computed(() => (agent.value?.id ?? '').replace(/^agent:/, ''))
const canStop = computed(() => working.value && !!props.stoppable && !!props.widgetId && !!laneId.value)
const stopping = ref(false)
async function stop() {
  if (!canStop.value || stopping.value) return
  stopping.value = true
  const ok = await stopBuildLane(props.widgetId!, laneId.value).catch(() => false)
  if (!ok) {
    stopping.value = false
    notify({ level: 'error', title: t('widget.chat.cli.team.stopFailed') })
  }
}
</script>

<template>
  <div class="wc-lane" role="listitem" :data-status="status" :data-lane="laneKey">
    <div class="wc-lane-head">
      <button type="button" class="wc-lane-row" :aria-expanded="open" :disabled="!task" :title="details || undefined" @click="expansion.toggle(laneKey, false)">
        <span class="wc-bullet" :class="tone" aria-hidden="true">
          <WidgetsChatWorkingMark v-if="working" size="xs" />
          <template v-else-if="status === 'done'">✓</template>
          <template v-else-if="status === 'failed'">✕</template>
          <template v-else-if="status === 'stopped'">■</template>
          <template v-else>○</template>
        </span>
        <span class="wc-lane-title wc-tool-name" :title="agent?.title ?? title">{{ title || t('widget.chat.cli.task.build') }}</span>
        <span class="wc-lane-track" aria-hidden="true">
          <span class="wc-lane-bar" :data-status="status" :style="barStyle">
            <span v-for="(s, i) in segments" :key="i" class="wc-lane-seg" :class="`wc-lane-seg--${s.kind}`" :style="{ width: s.width }" :title="s.label" />
          </span>
        </span>
        <span class="wc-lane-meta">
          <span v-if="currentFile" class="wc-lane-file" :title="currentFile.path">
            {{ fileText }}
          </span>
          <span>{{ elapsed }}</span>
          <span v-if="spend" class="wc-dim">· {{ spend }}</span>
        </span>
      </button>
      <button
        v-if="canStop"
        type="button"
        class="wc-lane-stop"
        :disabled="stopping"
        :title="t('widget.chat.cli.team.stop')"
        :aria-label="t('widget.chat.cli.team.stop')"
        @click="stop"
      >■</button>
    </div>
    <p v-if="liveLine && !open" class="wc-lane-live" :class="{ 'wc-lane-live--code': liveLine.code }">
      <template v-if="liveLine.code">&gt; </template>{{ liveLine.text }}
    </p>
    <div v-if="open && task" class="wc-lane-log">
      <WidgetsChatTaskCard
        log-only
        :agent="task.agent"
        :tools="task.tools"
        :rows="task.rows"
        :streamed-code="streamedCode"
        :stream-path="streamPath"
      />
    </div>
  </div>
</template>
