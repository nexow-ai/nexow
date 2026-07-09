<script setup lang="ts">
import type { WidgetVersion } from '~/widgets/db'
import { WIDGET_STARTER_TEMPLATE } from '~/codegen/widgetPrompt'

// Code tab body: View/Edit toggle, the read-only CodeBlock view, the CodeMirror
// editor, and the save actions. Markup moved verbatim from WidgetPromptPanel.vue.
// `modelValue` is the live editor draft (two-way bound back to the host); the
// host still owns the draft + the version actions and just wires `save`/
// `updateCurrent` to its composable.
const props = defineProps<{
  modelValue: string
  codeMode: 'view' | 'edit'
  activeVersion: WidgetVersion | null
  isModified: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'update:codeMode': [value: 'view' | 'edit']
  save: []
  updateCurrent: []
}>()

const { t } = useI18n()

// View/Edit toggle items for the SegmentedControl.
const modeItems = computed(() => [
  { value: 'view', label: t('widget.code.view'), icon: 'i-lucide-eye' },
  { value: 'edit', label: t('widget.code.edit'), icon: 'i-lucide-pencil' }
])

// A brand-new widget has no version yet — there's nothing to "view", so skip the
// toggle and drop straight into the editor.
const editOnly = computed(() => !props.activeVersion)
const showEditor = computed(() => editOnly.value || props.codeMode === 'edit')

// Seed the editor with a starter skeleton the first time a brand-new (code-less)
// widget's Edit view opens, so hand-writing a widget begins from a working render()
// + a quick tour of `ctx` instead of a blank page. Never overwrites real code or an
// in-progress draft, and seeds at most once per mount.
let seeded = false
function maybeSeedTemplate() {
  if (seeded || props.activeVersion || props.modelValue.trim() || !showEditor.value) return
  seeded = true
  emit('update:modelValue', WIDGET_STARTER_TEMPLATE)
}
onMounted(maybeSeedTemplate)
watch(showEditor, maybeSeedTemplate)
</script>

<template>
  <div v-if="!editOnly" class="flex shrink-0 items-center gap-1">
    <UiSegmentedControl
      :model-value="codeMode"
      :items="modeItems"
      @update:model-value="emit('update:codeMode', $event as 'view' | 'edit')"
    />
  </div>

  <!-- View: beautified, read-only -->
  <div v-if="!showEditor" class="min-h-40 flex-1 overflow-auto">
    <CodeBlock v-if="modelValue.trim()" :code="modelValue" />
    <p v-else class="text-xs text-dimmed">
      {{ $t('widget.code.noCode') }}
    </p>
  </div>

  <!-- Edit: CodeMirror editor (highlighting, search, undo) + save -->
  <template v-else>
    <CodeEditor
      :model-value="modelValue"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <!-- Save actions only surface — smoothly — when there are edits. -->
    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="opacity-0 translate-y-1"
      leave-active-class="transition duration-150 ease-in"
      leave-to-class="opacity-0 translate-y-1"
    >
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
    </Transition>
  </template>
</template>
