<script setup lang="ts">
// One tool call of the turn as a CLI row: "⏺ name(arg)" with a "⎿ result" line, collapsed
// by default. A write_file that is still streaming expands into the live code; an
// edit_file expands into its diff; anything else into the result text the model saw.
import { computed, watch } from 'vue'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import { resultSummary, toolTitle } from '~/widgets/chatTranscript'
import { formatDuration } from '~/codegen/usage'
import { useChatExpansion } from '~/composables/widgets/useWidgetChatExpansion'
import { languageForPath } from '~/components/code/codeLang'

const props = defineProps<{
  event: Extract<WidgetTurnEvent, { type: 'tool' }>
  /** The live write of the current turn, for a running write_file of the same path. */
  streamedCode?: string
  streamPath?: string
  /** Rendered inside a task card (indented, no heavy chrome). */
  nested?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const expansion = useChatExpansion()

const title = computed(() => toolTitle(props.event))
const summary = computed(() => resultSummary(props.event))
const input = computed(() => props.event.input ?? {})
const path = computed(() => (typeof input.value.path === 'string' ? input.value.path : ''))
const isWrite = computed(() => props.event.name === 'write_file' || props.event.name === 'write_widget')
const isEdit = computed(() => props.event.name === 'edit_file')
const isRepl = computed(() => props.event.name === 'run_js')
const replCode = computed(() => (typeof input.value.code === 'string' ? input.value.code : ''))
/** The live stream belongs to this row while the file being written is this one. */
const live = computed(() => isWrite.value && props.event.status === 'running' && !!props.streamedCode && (props.streamPath ?? '') === path.value)
const canExpand = computed(() => live.value || (isEdit.value && typeof input.value.old_string === 'string') || (isRepl.value && !!replCode.value) || !!props.event.result || !!summary.value)
const open = computed(() => expansion.isOpen(props.event.id, live.value))

// A write that just finished collapses to its "⎿ N lines" line — the code lives in the
// version now, and the row was only ever open to watch it land.
watch(() => props.event.status, (now, before) => {
  if (before === 'running' && now !== 'running' && isWrite.value) expansion.set(props.event.id, false)
})

const bulletClass = computed(() => {
  if (props.event.status === 'running') return 'wc-bullet--run'
  if (props.event.status === 'error' || summary.value?.tone === 'error') return 'wc-bullet--err'
  return 'wc-bullet--ok'
})

const language = computed(() => (path.value ? languageForPath(path.value) : 'js'))

const duration = computed(() => (typeof props.event.ms === 'number' && props.event.ms >= 1000 ? formatDuration(props.event.ms) : ''))
</script>

<template>
  <div class="wc-row wc-row--tool" :class="{ 'wc-row--nested': nested, 'wc-row--open': open }" :data-event-id="event.id" :data-tool="event.name">
    <button
      type="button"
      class="wc-row-head"
      :aria-expanded="canExpand ? open : undefined"
      :disabled="!canExpand"
      @click="canExpand && expansion.toggle(event.id, live)"
    >
      <span class="wc-bullet" :class="bulletClass" aria-hidden="true"><WidgetsChatWorkingMark v-if="event.status === 'running'" size="xs" /><template v-else>⏺</template></span>
      <span class="wc-head-text">
        <span class="wc-tool-name">{{ title.name }}</span><span v-if="title.arg" class="wc-dim">(</span><span v-if="title.arg" class="wc-arg">{{ title.arg }}</span><span v-if="title.arg" class="wc-dim">)</span>
      </span>
      <span v-if="duration" class="wc-dur">{{ duration }}</span>
    </button>

    <!-- Live code for the file being written right now. -->
    <div v-if="live && open" class="wc-code">
      <CodeStreamView :code="streamedCode ?? ''" :busy="true" :language="language" max-height="240px" />
    </div>

    <template v-else-if="open && isRepl">
      <div class="wc-code">
        <CodeStreamView :code="replCode" :busy="false" language="javascript" max-height="240px" />
      </div>
      <pre v-if="event.result" class="wc-result wc-result--body wc-console" :class="`wc-result--${summary?.tone ?? 'muted'}`">{{ event.result }}</pre>
    </template>

    <template v-else-if="open && isEdit && typeof input.old_string === 'string'">
      <WidgetsChatDiff :old-text="String(input.old_string)" :new-text="String(input.new_string ?? '')" />
      <p v-if="summary" class="wc-result" :class="`wc-result--${summary.tone}`">{{ summary.text }}</p>
    </template>

    <template v-else-if="open && event.result">
      <pre class="wc-result wc-result--body" :class="`wc-result--${summary?.tone ?? 'muted'}`">{{ event.result }}</pre>
    </template>

    <p v-else-if="summary && !live" class="wc-result" :class="`wc-result--${summary.tone}`">{{ summary.text }}</p>
    <p v-else-if="event.status === 'running' && !live" class="wc-result wc-result--muted wc-result--running">{{ t('widget.chat.cli.task.working') }}</p>
  </div>
</template>
