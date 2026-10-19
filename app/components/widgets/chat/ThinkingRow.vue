<script setup lang="ts">
// The model's reasoning for one round: "✻ Thinking…" with the latest line while it
// streams, "✻ Thought for 12s" once done; expands to the whole text.
import { computed } from 'vue'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import { useChatExpansion } from '~/composables/widgets/useWidgetChatExpansion'

const props = defineProps<{
  event: Extract<WidgetTurnEvent, { type: 'thinking' }>
  /** Elapsed ms for a block that carries no timing (the live turn). */
  elapsedMs?: number
}>()

const { t } = useI18n({ useScope: 'global' })
const expansion = useChatExpansion()
const open = computed(() => expansion.isOpen(props.event.id, false))

const latestLine = computed(() => {
  const lines = props.event.text.split('\n').map((l) => l.trim()).filter(Boolean)
  const last = lines[lines.length - 1] ?? ''
  return last.length > 160 ? `${last.slice(0, 159)}…` : last
})

const label = computed(() => {
  if (!props.event.done) return t('widget.chat.cli.thinking')
  const seconds = props.elapsedMs ? Math.max(1, Math.round(props.elapsedMs / 1000)) : null
  return seconds ? t('widget.chat.cli.thoughtFor', { seconds }) : t('widget.chat.cli.thought')
})
</script>

<template>
  <div class="wc-row wc-row--thinking" :data-event-id="event.id">
    <button
      type="button"
      class="wc-row-head"
      :aria-expanded="open"
      :aria-label="label"
      @click="expansion.toggle(event.id, false)"
    >
      <span class="wc-bullet wc-bullet--think" :class="{ 'wc-bullet--run': !event.done }" aria-hidden="true">✻</span>
      <span class="wc-head-text">
        <span class="wc-dim">{{ label }}</span>
        <span v-if="!event.done && !open && latestLine" class="wc-think-latest wc-dim">{{ latestLine }}</span>
      </span>
    </button>
    <pre v-if="open" class="wc-result wc-think-body">{{ event.text }}</pre>
  </div>
</template>
