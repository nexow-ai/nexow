<script setup lang="ts">
// EditableLabel — a text label that turns into an inline <input> on double-click
// and commits via Enter/blur (Escape cancels). It wraps useInlineRename so the
// "dblclick a span to edit it in an input" pattern no longer has to be hand-rolled
// in WidgetBox.vue, AppHeader.vue and WidgetLibraryPanel.vue.
//
// Use it as a v-model: the (trimmed, non-empty) committed value is emitted via
// update:modelValue. A parent can also call `start()` via a template ref to begin
// editing from an external "rename" button.
import { useInlineRename } from '~/composables/ui-chrome/useInlineRename'

const props = withDefaults(
  defineProps<{
    modelValue: string
    // When false, double-click does nothing — the label is display-only.
    editable?: boolean
    // Classes for the resting <span>.
    labelClass?: string
    // Classes for the editing <input>.
    inputClass?: string
  }>(),
  {
    editable: true,
    labelClass: 'truncate text-sm font-medium text-highlighted',
    inputClass: 'w-full bg-transparent text-sm font-medium text-highlighted outline-none'
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  // Fires when editing begins/ends, so a parent can freeze layout (e.g. the
  // responsive screen tabs) while a rename is in progress.
  'update:editing': [value: boolean]
}>()

// Commit pushes the new value up through v-model.
const { editing, draft, inputRef, start, commit, cancel } = useInlineRename((v) =>
  emit('update:modelValue', v)
)

watch(editing, v => emit('update:editing', v))

// Begin editing from the current model value (guarded by `editable`).
function startEditing() {
  if (!props.editable) return
  start(props.modelValue)
}

// Let an external trigger (e.g. a "rename" button) open the editor too, and
// expose `editing` so a draggable parent can suspend dragging while renaming.
defineExpose({ start: startEditing, editing })
</script>

<template>
  <input
    v-if="editing"
    ref="inputRef"
    v-model="draft"
    :class="inputClass"
    @pointerdown.stop
    @keydown.enter.prevent="commit"
    @keydown.esc.prevent="cancel"
    @blur="commit"
  >
  <span
    v-else
    :class="labelClass"
    @dblclick.stop="startEditing"
  >{{ modelValue }}</span>
</template>
