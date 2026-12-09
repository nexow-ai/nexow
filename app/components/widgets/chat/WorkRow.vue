<script setup lang="ts">
// One line standing for a stretch of the builder's own work (tool calls, reasoning, slice
// hand-overs): "⏺ Work done · 9 files changed · +1,240 lines · 3m 12s  Show details".
// The rows themselves render below it only when opened (Turn.vue does that), so a long
// build reads as a conversation rather than a log.
import { computed } from 'vue'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import { formatDuration } from '~/codegen/usage'
import { workSummary } from '~/widgets/chatTranscript'

const props = defineProps<{
  id: string
  events: WidgetTurnEvent[]
  open: boolean
  /** The turn is still streaming and this stretch is its latest. */
  live?: boolean
}>()
const emit = defineEmits<{ toggle: [] }>()

const { t, n } = useI18n({ useScope: 'global' })
const summary = computed(() => workSummary(props.events))
const working = computed(() => !!props.live || !!summary.value.running)

const parts = computed(() => {
  const s = summary.value
  const out: string[] = []
  if (s.files) out.push(t('widget.chat.cli.work.files', { count: s.files }, s.files))
  if (s.lines) out.push(t('widget.chat.cli.work.lines', { count: n(s.lines) }))
  if (!s.files && s.counts.read) out.push(t('widget.chat.cli.work.read', { count: s.counts.read }, s.counts.read))
  if (s.counts.tested) out.push(t('widget.chat.cli.work.tested', { count: s.counts.tested }, s.counts.tested))
  if (s.counts.searched) out.push(t('widget.chat.cli.work.searched', { count: s.counts.searched }, s.counts.searched))
  if (!out.length) {
    const steps = Object.values(s.counts).reduce((a, b) => a + (b ?? 0), 0)
    out.push(t('widget.chat.cli.work.steps', { count: steps }, steps))
  }
  if (s.ms && !working.value) out.push(formatDuration(s.ms))
  return out
})
</script>

<template>
  <div class="wc-row wc-row--work" :class="{ 'wc-row--open': open }" :data-work-id="id">
    <button type="button" class="wc-row-head" :aria-expanded="open" @click="emit('toggle')">
      <span class="wc-bullet" :class="working ? 'wc-bullet--run' : 'wc-bullet--ok'" aria-hidden="true">
        <WidgetsChatWorkingMark v-if="working" size="xs" /><template v-else>⏺</template>
      </span>
      <span class="wc-head-text">
        <span class="wc-tool-name">{{ working ? t('widget.chat.cli.work.working') : t('widget.chat.cli.work.done') }}</span>
        <span class="wc-dim"> · {{ parts.join(' · ') }}</span>
      </span>
      <span class="wc-dur wc-work-toggle">
        {{ open ? t('widget.chat.cli.work.hide') : t('widget.chat.cli.work.show') }}
        <UIcon :name="open ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-3" />
      </span>
    </button>
  </div>
</template>

<style scoped>
.wc-work-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  opacity: 0.7;
}
.wc-row-head:hover .wc-work-toggle {
  opacity: 1;
}
</style>
