<script setup lang="ts">
// Prompts typed while a turn was running, waiting their turn under the status line.
import type { QueuedPrompt } from '~/composables/widgets/useWidgetChat'

defineProps<{ items: QueuedPrompt[] }>()
const emit = defineEmits<{ remove: [id: string] }>()
const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div v-if="items.length" class="wc-queue">
    <div v-for="q in items" :key="q.id" class="wc-queue-item">
      <span class="wc-result wc-result--muted wc-queue-text">{{ t('widget.chat.cli.queued') }}: "{{ q.text }}"</span>
      <button type="button" class="wc-queue-remove" :aria-label="t('widget.chat.cli.queueRemove')" @click="emit('remove', q.id)">
        <UIcon name="i-lucide-x" class="size-3" />
      </button>
    </div>
  </div>
</template>
