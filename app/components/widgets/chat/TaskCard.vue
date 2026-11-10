<script setup lang="ts">
// A lane of the turn that ran beside the builder — a research/review/build subagent, or
// the verifier — as a task card: "⏺ Build(chart module)" with "⎿ writing lib/chart.js ·
// 3 tool uses · 4.1k tokens · 22s", its owned files as chips, and — expanded — the
// agent's FULL LOG in the order it happened: its reasoning, its own prose (narration and
// report) and every tool call with its result. While it works, the latest line of that
// log shows under the head, so a board of parallel agents reads at a glance.
import { computed } from 'vue'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import { formatDuration, formatTokens } from '~/codegen/usage'
import { toolTitle } from '~/widgets/chatTranscript'
import { useChatExpansion } from '~/composables/widgets/useWidgetChatExpansion'

type ToolEvent = Extract<WidgetTurnEvent, { type: 'tool' }>

const props = defineProps<{
  agent: Extract<WidgetTurnEvent, { type: 'agent' }>
  tools: ToolEvent[]
  /** The lane's whole log in order (tool rows, reasoning, prose). Absent = tools only. */
  rows?: WidgetTurnEvent[]
  streamedCode?: string
  streamPath?: string
  /** Only the log: the board's row already shows the head, status and files. */
  logOnly?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const expansion = useChatExpansion()
const open = computed(() => expansion.isOpen(props.agent.id, false))

const roleLabel = computed(() => t(`widget.chat.cli.task.${props.agent.role}`))
const working = computed(() => props.agent.status === 'working')
const log = computed<WidgetTurnEvent[]>(() => props.rows ?? props.tools)
const hasProse = computed(() => log.value.some((r) => r.type === 'text'))

/** Files this lane wrote (a write/edit that landed), for the owned-file chips. */
const written = computed(() => {
  const set = new Set<string>()
  for (const tool of props.tools) {
    if (tool.status !== 'done') continue
    if (tool.name !== 'write_file' && tool.name !== 'edit_file') continue
    const path = typeof tool.input?.path === 'string' ? tool.input.path : ''
    if (path) set.add(path)
  }
  return set
})
const files = computed(() => {
  const owned = props.agent.files ?? []
  const extra = [...written.value].filter((p) => !owned.some((o) => (o.endsWith('/') ? p.startsWith(o) : o === p)))
  return [
    ...owned.map((path) => ({ path, done: path.endsWith('/') ? [...written.value].some((p) => p.startsWith(path)) : written.value.has(path) })),
    ...extra.map((path) => ({ path, done: true }))
  ]
})
const writing = computed(() => {
  for (let i = props.tools.length - 1; i >= 0; i--) {
    const tool = props.tools[i]!
    if (tool.status === 'running' && (tool.name === 'write_file' || tool.name === 'edit_file') && typeof tool.input?.path === 'string') return tool.input.path
  }
  return null
})

/** What a working lane is doing right now — the live line under its head. */
const latest = computed(() => {
  if (!working.value) return ''
  for (let i = log.value.length - 1; i >= 0; i--) {
    const r = log.value[i]!
    if (r.type === 'text' || r.type === 'thinking') {
      const lines = r.text.split('\n').map((l) => l.trim()).filter(Boolean)
      const last = lines[lines.length - 1] ?? ''
      if (last) return last.length > 140 ? `${last.slice(0, 139)}…` : last
    }
    if (r.type === 'tool') {
      // The status line already says "writing <file>" — don't print it twice.
      if (r.status === 'running' && writing.value) return ''
      const { name, arg } = toolTitle(r)
      return arg ? `${name}(${arg})` : name
    }
  }
  return ''
})

const summary = computed(() => {
  const a = props.agent
  if (a.status === 'working') {
    if (a.role === 'verifier' && typeof a.count === 'number' && a.count > 0) return t('widget.chat.cli.task.probing', { count: a.count }, a.count)
    if (writing.value) return t('widget.chat.cli.task.writing', { path: writing.value })
    if (a.phase) return t(`widget.chat.cli.task.phase.${a.phase}`)
    return t('widget.chat.cli.task.working')
  }
  const parts: string[] = []
  if (a.status === 'failed') parts.push(t('widget.chat.cli.task.failed'))
  if (a.status === 'stopped') parts.push(t('widget.chat.cli.task.stopped'))
  if (a.role === 'verifier') {
    parts.push(typeof a.issues === 'number' && a.issues > 0 ? t('widget.chat.cli.task.issues', { count: a.issues }, a.issues) : t('widget.chat.cli.task.clean'))
    if (props.tools.length) parts.push(t('widget.chat.cli.task.endpoints', { count: props.tools.length }, props.tools.length))
  } else {
    if (a.role === 'build' && written.value.size) parts.push(t('widget.chat.cli.task.filesWritten', { count: written.value.size }, written.value.size))
    parts.push(t('widget.chat.cli.toolUses', { count: props.tools.length }, props.tools.length))
    if (a.tokens) parts.push(t('widget.chat.tokensUsed', { count: formatTokens(a.tokens) }))
  }
  if (a.ms) parts.push(formatDuration(a.ms))
  return parts.join(' · ')
})

const tone = computed(() => {
  if (working.value) return 'wc-bullet--run'
  if (props.agent.status === 'stopped') return 'wc-bullet--stop'
  if (props.agent.status === 'failed' || (props.agent.role === 'verifier' && (props.agent.issues ?? 0) > 0)) return 'wc-bullet--err'
  return 'wc-bullet--ok'
})
</script>

<template>
  <div v-if="logOnly" class="wc-task-children wc-task-children--board" :aria-label="t('widget.chat.cli.task.log')">
    <!-- The board row shows the CURRENT file; the log lists every file the agent owns. -->
    <div v-if="files.length" class="wc-task-files">
      <span
        v-for="f in files"
        :key="f.path"
        class="wc-task-file"
        :class="{ 'wc-task-file--done': f.done }"
        :title="f.path"
      >
        <UIcon :name="f.done ? 'i-lucide-file-check-2' : writing === f.path ? 'i-lucide-file-pen-line' : 'i-lucide-file'" class="size-3 shrink-0" />
        <span class="truncate">{{ f.path }}</span>
      </span>
    </div>
    <template v-for="row in log" :key="row.id">
      <WidgetsChatThinkingRow v-if="row.type === 'thinking'" :event="row" />
      <WidgetsChatTextRow v-else-if="row.type === 'text'" :text="row.text" :active="!row.done && working" />
      <WidgetsChatToolRow
        v-else-if="row.type === 'tool'"
        :event="row"
        :streamed-code="streamedCode"
        :stream-path="streamPath"
        nested
      />
    </template>
    <pre v-if="agent.summary && !hasProse" class="wc-result wc-result--body wc-result--muted wc-task-report">{{ agent.summary }}</pre>
  </div>
  <div v-else class="wc-row wc-row--task" :data-event-id="agent.id" :data-role="agent.role" :data-status="agent.status">
    <button type="button" class="wc-row-head" :aria-expanded="open" @click="expansion.toggle(agent.id, false)">
      <span class="wc-bullet" :class="tone" aria-hidden="true"><WidgetsChatWorkingMark v-if="working" size="xs" /><template v-else>⏺</template></span>
      <span class="wc-head-text">
        <span class="wc-tool-name">{{ roleLabel }}</span><template v-if="agent.title"><span class="wc-dim">(</span><span class="wc-arg">{{ agent.title }}</span><span class="wc-dim">)</span></template>
      </span>
    </button>
    <p class="wc-result" :class="agent.status === 'failed' ? 'wc-result--error' : 'wc-result--muted'">{{ summary }}</p>
    <div v-if="files.length" class="wc-task-files">
      <span
        v-for="f in files"
        :key="f.path"
        class="wc-task-file"
        :class="{ 'wc-task-file--done': f.done }"
        :title="f.path"
      >
        <UIcon :name="f.done ? 'i-lucide-file-check-2' : writing === f.path ? 'i-lucide-file-pen-line' : 'i-lucide-file'" class="size-3 shrink-0" />
        <span class="truncate">{{ f.path }}</span>
      </span>
    </div>
    <p v-if="latest && !open" class="wc-task-latest wc-dim">{{ latest }}</p>
    <div v-if="open" class="wc-task-children" :aria-label="t('widget.chat.cli.task.log')">
      <template v-for="row in log" :key="row.id">
        <WidgetsChatThinkingRow v-if="row.type === 'thinking'" :event="row" />
        <WidgetsChatTextRow v-else-if="row.type === 'text'" :text="row.text" :active="!row.done && working" />
        <WidgetsChatToolRow
          v-else-if="row.type === 'tool'"
          :event="row"
          :streamed-code="streamedCode"
          :stream-path="streamPath"
          nested
        />
      </template>
      <pre v-if="agent.summary && !hasProse" class="wc-result wc-result--body wc-result--muted wc-task-report">{{ agent.summary }}</pre>
    </div>
  </div>
</template>
