<script setup lang="ts">
// One prose block of an assistant turn: the CLI's "⏺" line, markdown rendered.
defineProps<{
  text: string
  /** Still streaming — shows the caret. */
  active?: boolean
  /** Error tone (the turn failed after saying this). */
  error?: boolean
}>()
</script>

<template>
  <div class="wc-row wc-row--text" :class="{ 'wc-row--error': error }">
    <span class="wc-bullet" :class="active ? 'wc-bullet--run' : error ? 'wc-bullet--err' : 'wc-bullet--ok'" aria-hidden="true">⏺</span>
    <div class="wc-row-body min-w-0 flex-1">
      <CodeMarkdownBody :source="text" :active="active" class="wc-prose break-words" />
    </div>
  </div>
</template>
