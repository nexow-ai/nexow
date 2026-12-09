<script setup lang="ts">
// The model's reasoning for one round. While it streams, the live status line (the
// rotating verb, elapsed time, interrupt) takes the "✻ Thinking…" slot. The reasoning
// itself is not previewed while it streams: it is the model's scratch work (often in
// English whatever language the user wrote in), not something said to the user. Once
// done: "✻ Thought for 12s", expanding to the whole text on request.
import { computed, useSlots } from 'vue'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import { useChatExpansion } from '~/composables/widgets/useWidgetChatExpansion'

const props = defineProps<{
  event: Extract<WidgetTurnEvent, { type: 'thinking' }>
  /** The turn's time, for a block recorded before blocks carried their own — passed only
   *  when it is the turn's sole block, where the two are the same thing. */
  elapsedMs?: number
}>()

const { t } = useI18n({ useScope: 'global' })
const slots = useSlots()
const expansion = useChatExpansion()
const open = computed(() => expansion.isOpen(props.event.id, false))
/** The pending turn hands its status line in, and that line replaces "Thinking…". */
const hostsStatus = computed(() => !props.event.done && !!slots.status)

const label = computed(() => {
  if (!props.event.done) return t('widget.chat.cli.thinking')
  const ms = props.event.ms ?? props.elapsedMs
  const seconds = ms !== undefined ? Math.max(1, Math.round(ms / 1000)) : null
  return seconds ? t('widget.chat.cli.thoughtFor', { seconds }) : t('widget.chat.cli.thought')
})
</script>

<template>
  <div class="wc-row wc-row--thinking" :class="{ 'wc-row--status-host': hostsStatus }" :data-event-id="event.id">
    <div v-if="hostsStatus" class="wc-think-status">
      <slot name="status" />
    </div>
    <template v-else>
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
        </span>
      </button>
      <pre v-if="open" class="wc-result wc-think-body">{{ event.text }}</pre>
    </template>
  </div>
</template>
