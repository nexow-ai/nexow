<script setup lang="ts">
// The "/" and "@" completion list of the composer. Keyboard navigation lives in the
// composer (the textarea keeps focus); this only paints and takes clicks.
export interface PaletteItem {
  id: string
  kind: 'command' | 'file' | 'venue'
  label: string
  hint?: string
  description?: string
}

defineProps<{
  items: PaletteItem[]
  highlighted: number
  kind: 'slash' | 'mention'
}>()
const emit = defineEmits<{ pick: [item: PaletteItem]; hover: [index: number] }>()
const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div class="wc-palette" role="listbox" :aria-label="kind === 'slash' ? t('widget.chat.cli.palette.commands') : t('widget.chat.cli.palette.files')">
    <p v-if="!items.length" class="wc-palette-empty wc-dim">{{ t('widget.chat.cli.palette.noMatch') }}</p>
    <button
      v-for="(item, i) in items"
      :key="item.id"
      type="button"
      class="wc-palette-item"
      :class="{ 'wc-palette-item--active': i === highlighted }"
      role="option"
      :aria-selected="i === highlighted"
      :data-kind="item.kind"
      @mousedown.prevent
      @mouseenter="emit('hover', i)"
      @click="emit('pick', item)"
    >
      <span class="wc-palette-label">{{ item.label }}<span v-if="item.hint" class="wc-palette-hint wc-dim"> {{ item.hint }}</span></span>
      <span v-if="item.description" class="wc-palette-desc wc-dim">{{ item.description }}</span>
    </button>
  </div>
</template>
