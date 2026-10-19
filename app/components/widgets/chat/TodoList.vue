<script setup lang="ts">
// The model's plan for the turn, as a checklist that updates in place.
import type { WidgetTodoItem } from '~/codegen/turnEvents'

defineProps<{ items: WidgetTodoItem[] }>()
const { t } = useI18n({ useScope: 'global' })
const glyph = (status: WidgetTodoItem['status']) => (status === 'done' ? '☒' : status === 'in_progress' ? '◐' : '☐')
</script>

<template>
  <div class="wc-row wc-row--todo" role="list" :aria-label="t('widget.chat.cli.todo')">
    <div
      v-for="(item, i) in items"
      :key="i"
      class="wc-todo-item"
      :class="`wc-todo-item--${item.status.replace('_', '-')}`"
      role="listitem"
    >
      <span class="wc-todo-glyph" aria-hidden="true">{{ glyph(item.status) }}</span>
      <span class="wc-todo-text">{{ item.text }}</span>
    </div>
  </div>
</template>
