<script setup lang="ts">
// Agents the builder ran IN PARALLEL — the orchestration board of a large build. One head
// line for the team ("⏺ Team · 4 agents in parallel" + done/total, files, tokens, wall
// time and a progress bar), then one task card per agent, each expanding to that agent's
// full log. The wall time is the team's, not the sum: parallel agents overlap.
import { computed } from 'vue'
import type { TaskItem } from '~/widgets/chatTranscript'
import { formatDuration, formatTokens } from '~/codegen/usage'

const props = defineProps<{
  id: string
  tasks: TaskItem[]
  streamedCode?: string
  streamPath?: string
}>()

const { t } = useI18n({ useScope: 'global' })

const total = computed(() => props.tasks.length)
const working = computed(() => props.tasks.filter((x) => x.agent.status === 'working').length)
const failed = computed(() => props.tasks.filter((x) => x.agent.status === 'failed').length)
const done = computed(() => total.value - working.value)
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
const wallMs = computed(() => props.tasks.reduce((n, x) => Math.max(n, x.agent.ms ?? 0), 0))
const percent = computed(() => (total.value ? Math.round((done.value / total.value) * 100) : 0))

const summary = computed(() => {
  const parts = [t('widget.chat.cli.team.progress', { done: done.value, total: total.value })]
  if (failed.value) parts.push(t('widget.chat.cli.team.failed', { count: failed.value }, failed.value))
  if (files.value) parts.push(t('widget.chat.cli.task.filesWritten', { count: files.value }, files.value))
  if (tokens.value) parts.push(t('widget.chat.tokensUsed', { count: formatTokens(tokens.value) }))
  if (!working.value && wallMs.value) parts.push(formatDuration(wallMs.value))
  return parts.join(' · ')
})
const tone = computed(() => (working.value ? 'wc-bullet--run' : failed.value ? 'wc-bullet--err' : 'wc-bullet--ok'))
</script>

<template>
  <div class="wc-row wc-row--team" :data-event-id="id" :data-working="working">
    <span class="wc-bullet" :class="tone" aria-hidden="true"><WidgetsChatWorkingMark v-if="working" size="xs" /><template v-else>⏺</template></span>
    <span class="wc-head-text">
      <span class="wc-tool-name">{{ t('widget.chat.cli.team.title') }}</span>
      <span class="wc-dim"> · {{ t('widget.chat.cli.team.parallel', { count: total }, total) }}</span>
    </span>
    <p class="wc-result wc-result--muted">{{ summary }}</p>
    <div
      class="wc-team-bar"
      role="progressbar"
      :aria-valuenow="percent"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-label="t('widget.chat.cli.team.progress', { done, total })"
    >
      <span class="wc-team-bar-fill" :class="{ 'wc-team-bar-fill--err': failed && !working }" :style="{ width: `${percent}%` }" />
    </div>
    <div class="wc-team-lanes">
      <WidgetsChatTaskCard
        v-for="task in tasks"
        :key="task.agent.id"
        :agent="task.agent"
        :tools="task.tools"
        :rows="task.rows"
        :streamed-code="streamedCode"
        :stream-path="streamPath"
      />
    </div>
  </div>
</template>
