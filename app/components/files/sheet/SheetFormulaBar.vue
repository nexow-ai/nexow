<script setup lang="ts">
// The row above the grid: the selected cell's address (type another to jump there), its
// formula or value, and while editing, undo/redo and the row and column actions (the
// same ones the right-click menu has, for touch screens).
import { ref, watch } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui'

const props = defineProps<{
  address: string
  /** The cell's formula or value, or the draft being typed. */
  text: string
  editing: boolean
  /** The selected cell is a formula this editor couldn't recalculate. */
  stale: boolean
  /** The draft doesn't parse. */
  invalid: boolean
  canUndo: boolean
  canRedo: boolean
  actions: DropdownMenuItem[][]
}>()

const emit = defineEmits<{
  goto: [ref: string]
  /** The text box took focus: start a draft from the bar. */
  focus: []
  input: [text: string]
  key: [event: KeyboardEvent]
  undo: []
  redo: []
}>()

const { t } = useI18n({ useScope: 'global' })

const addressDraft = ref(props.address)
watch(() => props.address, (v) => (addressDraft.value = v))

function onAddressKey(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    e.preventDefault()
    emit('goto', addressDraft.value)
  } else if (e.key === 'Escape') {
    e.preventDefault()
    addressDraft.value = props.address
    ;(e.target as HTMLInputElement).blur()
  }
}
</script>

<template>
  <div class="flex h-8 shrink-0 items-center gap-1 border-b border-default bg-default px-1.5">
    <input
      v-model="addressDraft"
      class="h-6 w-16 shrink-0 rounded border border-default bg-elevated px-1.5 font-mono text-[11px] text-default outline-none focus:border-primary sm:w-24"
      :aria-label="t('files.sheet.nameBox')"
      spellcheck="false"
      autocomplete="off"
      @focus="($event.target as HTMLInputElement).select()"
      @blur="addressDraft = address"
      @keydown="onAddressKey"
    >
    <UIcon name="i-lucide-square-function" class="size-4 shrink-0 text-dimmed" />
    <input
      v-if="editing"
      :value="text"
      class="h-6 min-w-0 flex-1 rounded border bg-default px-1.5 font-mono text-xs text-default outline-none"
      :class="invalid ? 'border-error' : 'border-transparent focus:border-primary'"
      :aria-label="t('files.sheet.contents')"
      :aria-invalid="invalid || undefined"
      spellcheck="false"
      autocomplete="off"
      @focus="emit('focus')"
      @input="emit('input', ($event.target as HTMLInputElement).value)"
      @keydown="emit('key', $event)"
    >
    <div v-else class="min-w-0 flex-1 truncate px-1.5 font-mono text-xs text-default select-text" :title="text">
      {{ text }}
    </div>
    <UTooltip v-if="stale" :text="t('files.sheet.staleTitle')">
      <span class="flex shrink-0 items-center gap-1 rounded bg-warning/10 px-1.5 py-0.5 text-[11px] font-medium text-warning">
        <UIcon name="i-lucide-triangle-alert" class="size-3.5" />
        <span class="hidden sm:inline">{{ t('files.sheet.stale') }}</span>
      </span>
    </UTooltip>
    <template v-if="editing">
      <UTooltip :text="t('files.sheet.undo')">
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-undo-2" :disabled="!canUndo" :aria-label="t('files.sheet.undo')" @click="emit('undo')" />
      </UTooltip>
      <UTooltip :text="t('files.sheet.redo')">
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-redo-2" :disabled="!canRedo" :aria-label="t('files.sheet.redo')" @click="emit('redo')" />
      </UTooltip>
      <UDropdownMenu :items="actions" :content="{ align: 'end' }">
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-table-properties" :aria-label="t('files.sheet.rowsCols')" />
      </UDropdownMenu>
    </template>
  </div>
</template>
