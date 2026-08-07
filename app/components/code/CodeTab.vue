<script setup lang="ts">
import type { WidgetVersion } from '~/widgets/db'
import { WIDGET_STARTER_TEMPLATE } from '~/codegen/widgetPrompt'

// Code tab body: native editor and save actions. The editor is always shown (no
// separate read-only view) so scroll, selection, and editing stay predictable.
// `modelValue` is the live editor draft (two-way bound back to the host); the
// host still owns the draft + the version actions and just wires `save`/
// `updateCurrent` to its composable.
const props = withDefaults(
  defineProps<{
    modelValue: string
    activeVersion: WidgetVersion | null
    isModified: boolean
    /** True while codegen is streaming — show a live preview instead of the editor. */
    generating?: boolean
    /** Incremental module source as write_widget streams in. */
    streamedCode?: string
    /**
     * This copy came from a version published COMPILED, so it may be read and run but
     * not changed (see ~/widgets/compiled).
     *
     * The save actions are hidden rather than shown-and-disabled, and a line says why:
     * the store refuses these writes anyway, so leaving the buttons up would offer an
     * action that silently does nothing — the worst of the three options.
     */
    readOnly?: boolean
  }>(),
  { generating: false, streamedCode: '', readOnly: false }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  save: []
  updateCurrent: []
  /** Discard unsaved edits and restore the active version's code. */
  cancel: []
}>()

// Brand-new widget: show the starter skeleton in the editor without pushing it into
// the parent draft until the user actually edits (keeps isModified false).
const starterDoc = computed(() =>
  !props.activeVersion && !props.modelValue.trim() ? WIDGET_STARTER_TEMPLATE : undefined
)

// While a rebuild is in flight the stream buffer is cleared first — keep the current
// version on screen until the first new line lands, instead of flashing "// Generating…".
const currentCode = computed(
  () => props.modelValue || props.activeVersion?.code || ''
)
const previewCode = computed(() => props.streamedCode || currentCode.value)
const waitingForFirstCode = computed(
  () => props.generating && !props.streamedCode.trim() && !currentCode.value.trim()
)
</script>

<template>
  <div class="flex h-full min-h-0 flex-1 flex-col gap-2 overflow-hidden">
    <!-- Live stream while codegen is in flight (write_widget tool input). -->
    <div v-if="generating" class="min-h-0 flex-1 overflow-auto">
      <CodeStreamWaitingAscii v-if="waitingForFirstCode" />
      <CodeBlock v-else :code="previewCode" />
    </div>
    <LazyCodeEditor
      v-else
      :model-value="modelValue"
      :initial-doc="starterDoc"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <p
      v-if="readOnly"
      class="flex shrink-0 items-start gap-1.5 rounded-lg border border-default p-2 text-[11px] leading-4 text-muted"
    >
      <UIcon name="i-lucide-package" class="mt-px size-3.5 shrink-0" />
      {{ $t('widget.code.compiledReadOnly') }}
    </p>
    <div v-else-if="!generating && isModified" class="flex shrink-0 items-center gap-2">
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-x"
        :label="$t('widget.code.cancel')"
        @click="emit('cancel')"
      />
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
