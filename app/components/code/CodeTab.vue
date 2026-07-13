<script setup lang="ts">
import type { WidgetVersion } from '~/widgets/db'
import { WIDGET_STARTER_TEMPLATE } from '~/codegen/widgetPrompt'

// Code tab body: syntax-highlighted CodeMirror editor and save actions. The editor
// is always shown (no separate read-only view) so colours stay consistent.
// `modelValue` is the live editor draft (two-way bound back to the host); the
// host still owns the draft + the version actions and just wires `save`/
// `updateCurrent` to its composable.
const props = defineProps<{
  modelValue: string
  activeVersion: WidgetVersion | null
  isModified: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  save: []
  updateCurrent: []
}>()

// Brand-new widget: show the starter skeleton in the editor without pushing it into
// the parent draft until the user actually edits (keeps isModified false).
const starterDoc = computed(() =>
  !props.activeVersion && !props.modelValue.trim() ? WIDGET_STARTER_TEMPLATE : undefined
)
</script>

<template>
  <CodeEditor
    :model-value="modelValue"
    :initial-doc="starterDoc"
    @update:model-value="emit('update:modelValue', $event)"
  />
  <div v-if="isModified" class="flex shrink-0 items-center gap-2">
    <UButton
      size="xs"
      color="neutral"
      variant="outline"
      icon="i-lucide-pencil-line"
      :label="$t('widget.code.updateCurrentVersion')"
      :disabled="!activeVersion || !modelValue.trim()"
      @click="emit('updateCurrent')"
    />
    <UButton
      size="xs"
      color="primary"
      icon="i-lucide-save"
      :label="$t('widget.code.saveAsNewVersion')"
      :disabled="!modelValue.trim()"
      @click="emit('save')"
    />
  </div>
</template>
