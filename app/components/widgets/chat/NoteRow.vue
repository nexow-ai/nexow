<script setup lang="ts">
// A "⎿" line that is not a tool result: an interruption, an error, a stopped turn,
// or a local note (/help, /cost output).
defineProps<{
  kind: 'interrupted' | 'error' | 'stopped' | 'info' | 'help' | 'cost'
  text?: string
}>()
const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div class="wc-row wc-row--note" :class="`wc-row--note-${kind}`">
    <p class="wc-result" :class="kind === 'error' ? 'wc-result--error' : 'wc-result--muted'">
      <template v-if="kind === 'interrupted'">{{ t('widget.chat.cli.interrupted') }}</template>
      <template v-else-if="kind === 'stopped'">{{ t('widget.chat.stoppedNote') }}</template>
      <template v-else-if="kind === 'error'">{{ t('widget.chat.cli.error', { message: text ?? '' }) }}</template>
      <template v-else><span class="wc-note-text">{{ text }}</span></template>
    </p>
  </div>
</template>
