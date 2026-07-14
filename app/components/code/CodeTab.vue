<script setup lang="ts">
import type { WidgetVersion } from '~/widgets/db'
import { WIDGET_STARTER_TEMPLATE } from '~/codegen/widgetPrompt'

// Code tab body: native editor and save actions. The editor is always shown (no
// separate read-only view) so scroll, selection, and editing stay predictable.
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
  <div class="flex h-full min-h-0 flex-1 flex-col gap-2 overflow-hidden">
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
  </div>
</template>
