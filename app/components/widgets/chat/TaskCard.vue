<script setup lang="ts">
// A lane of the turn that ran beside the builder — a research/review subagent, or the
// verifier — as a task card: "⏺ Research(find a tides API)" with "⎿ 3 tool uses · 4.1k
// tokens · 22s", expanding to the nested tool rows and the agent's report.
import { computed } from 'vue'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import { formatDuration, formatTokens } from '~/codegen/usage'
import { useChatExpansion } from '~/composables/widgets/useWidgetChatExpansion'

const props = defineProps<{
  agent: Extract<WidgetTurnEvent, { type: 'agent' }>
  tools: Extract<WidgetTurnEvent, { type: 'tool' }>[]
  streamedCode?: string
  streamPath?: string
}>()

const { t } = useI18n({ useScope: 'global' })
const expansion = useChatExpansion()
const open = computed(() => expansion.isOpen(props.agent.id, false))

const roleLabel = computed(() => t(`widget.chat.cli.task.${props.agent.role}`))
const working = computed(() => props.agent.status === 'working')

const summary = computed(() => {
  const a = props.agent
  if (a.status === 'working') {
    if (a.role === 'verifier' && typeof a.count === 'number' && a.count > 0) return t('widget.chat.cli.task.probing', { count: a.count }, a.count)
    return t('widget.chat.cli.task.working')
  }
  const parts: string[] = []
  if (a.status === 'failed') parts.push(t('widget.chat.cli.task.failed'))
  if (a.role === 'verifier') {
    parts.push(typeof a.issues === 'number' && a.issues > 0 ? t('widget.chat.cli.task.issues', { count: a.issues }, a.issues) : t('widget.chat.cli.task.clean'))
    if (props.tools.length) parts.push(t('widget.chat.cli.task.endpoints', { count: props.tools.length }, props.tools.length))
  } else {
    parts.push(t('widget.chat.cli.toolUses', { count: props.tools.length }, props.tools.length))
    if (a.tokens) parts.push(t('widget.chat.tokensUsed', { count: formatTokens(a.tokens) }))
  }
  if (a.ms) parts.push(formatDuration(a.ms))
  return parts.join(' · ')
})

const tone = computed(() => {
  if (working.value) return 'wc-bullet--run'
  if (props.agent.status === 'failed' || (props.agent.role === 'verifier' && (props.agent.issues ?? 0) > 0)) return 'wc-bullet--err'
  return 'wc-bullet--ok'
})
</script>

<template>
  <div class="wc-row wc-row--task" :data-event-id="agent.id" :data-role="agent.role">
    <button type="button" class="wc-row-head" :aria-expanded="open" @click="expansion.toggle(agent.id, false)">
      <span class="wc-bullet" :class="tone" aria-hidden="true"><WidgetsChatWorkingMark v-if="working" size="xs" /><template v-else>⏺</template></span>
      <span class="wc-head-text">
        <span class="wc-tool-name">{{ roleLabel }}</span><template v-if="agent.title"><span class="wc-dim">(</span><span class="wc-arg">{{ agent.title }}</span><span class="wc-dim">)</span></template>
      </span>
    </button>
    <p class="wc-result" :class="agent.status === 'failed' ? 'wc-result--error' : 'wc-result--muted'">{{ summary }}</p>
    <div v-if="open" class="wc-task-children">
      <WidgetsChatToolRow
        v-for="tool in tools"
        :key="tool.id"
        :event="tool"
        :streamed-code="streamedCode"
        :stream-path="streamPath"
        nested
      />
      <pre v-if="agent.summary" class="wc-result wc-result--body wc-result--muted wc-task-report">{{ agent.summary }}</pre>
    </div>
  </div>
</template>
