<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useConnectors } from '~/composables/useConnectors'
import { isDefaultWidgetTitle } from '~/composables/useDashboards'
import { useWidgetVersions } from '~/composables/useWidgetVersions'
import { type WidgetLogEntry } from '~/utils/widgetDb'

const props = withDefaults(
  defineProps<{ widgetId: string; widgetTitle: string; logs?: WidgetLogEntry[] }>(),
  { logs: () => [] }
)
// `savedVersion` distinguishes a real code change (new version) from a plain
// restore, so the host only snapshots the widget to the library when it changed.
// `rename` carries an auto-generated title back to the host on the first prompt.
const emit = defineEmits<{
  generated: [opts?: { savedVersion?: boolean }]
  rename: [title: string]
  clearLogs: []
}>()

const { ensureLoaded } = useConnectors()

// Version state + actions live in the composable; the panel keeps the UI refs
// (active tab, code-mode, prompt text, editor draft) and does the emitting.
// generating / streamedCode / error come from the SAME composable that runs the
// generation, so the loader + live streaming preview stay wired to it.
const versions = useWidgetVersions(() => props.widgetId)
const { record, activeVersion, isFirstPrompt, history, generating, streamedCode, error } = versions

const tab = ref<'prompt' | 'code' | 'logs'>('prompt')
const codeMode = ref<'view' | 'edit'>('view')
const promptText = ref('')
const codeDraft = ref('')

// True while we're deriving an automatic title (before code generation starts),
// so the button keeps its loading state across both async steps.
const naming = ref(false)
const busy = computed(() => generating.value || naming.value)

// Prompt/Code tab buttons (Logs is rendered separately so it can carry the
// error-count chip).
const tabItems = [
  { value: 'prompt', label: 'Prompt' },
  { value: 'code', label: 'Code' }
]

const logErrorCount = computed(() => props.logs.filter((l) => l.level === 'error').length)

// The editor has unsaved changes vs. the active version's stored code.
const isModified = computed(() => versions.isModified(codeDraft.value))

async function refresh() {
  codeDraft.value = await versions.refresh()
}

onMounted(() => {
  refresh()
  ensureLoaded()
})

async function onGenerate() {
  if (busy.value) return
  const text = promptText.value.trim()
  if (!text) return

  // On the widget's first prompt, if it still carries the default "Widget N"
  // name, derive a short title from the prompt and apply it BEFORE codegen — so
  // the rename is visible while the code streams in. The user can rename anytime;
  // a custom name is left untouched, and later prompts never auto-rename.
  if (isFirstPrompt.value && isDefaultWidgetTitle(props.widgetTitle)) {
    naming.value = true
    try {
      const title = await versions.generateTitle(text)
      if (title) emit('rename', title)
    } finally {
      naming.value = false
    }
  }

  const result = await versions.generate(text)
  if (!result) return
  promptText.value = ''
  codeDraft.value = activeVersion.value?.code ?? ''
  emit('generated', { savedVersion: result.savedVersion })
}

async function onRestore(versionId: string) {
  await versions.restore(versionId)
  codeDraft.value = activeVersion.value?.code ?? ''
  emit('generated')
}

async function onSaveCode() {
  const result = await versions.saveCode(codeDraft.value)
  if (!result) return
  codeDraft.value = activeVersion.value?.code ?? ''
  emit('generated', { savedVersion: result.savedVersion })
}

async function onUpdateCurrent() {
  const result = await versions.updateCurrent(codeDraft.value)
  if (!result) return
  codeDraft.value = activeVersion.value?.code ?? ''
  emit('generated', { savedVersion: result.savedVersion })
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-2 p-2 text-sm">
    <!-- Tabs -->
    <div class="flex shrink-0 gap-1">
      <SegmentedControl
        :model-value="tab"
        :items="tabItems"
        @update:model-value="tab = $event as 'prompt' | 'code'"
      />
      <UChip :show="logErrorCount > 0" color="error" size="sm" :inset="true">
        <UButton
          size="xs"
          :variant="tab === 'logs' ? 'soft' : 'ghost'"
          :color="tab === 'logs' ? 'primary' : 'neutral'"
          label="Logs"
          @click="tab = 'logs'"
        />
      </UChip>
    </div>

    <!-- Prompt tab -->
    <template v-if="tab === 'prompt'">
      <textarea
        v-model="promptText"
        :disabled="busy"
        placeholder="Describe the widget — e.g. 'BTC/USDT 1h candlestick chart with a 20-period moving average'"
        class="h-20 shrink-0 resize-none rounded-lg border border-default bg-default/40 p-2 text-sm outline-none focus:border-primary/60"
        @keydown.enter.meta.prevent="onGenerate"
        @keydown.enter.ctrl.prevent="onGenerate"
      />
      <div class="flex shrink-0 items-center gap-2">
        <UButton
          size="xs"
          color="primary"
          :loading="busy"
          :disabled="!promptText.trim()"
          :label="activeVersion ? 'Regenerate' : 'Generate'"
          icon="i-lucide-wand-sparkles"
          @click="onGenerate"
        />
        <span class="text-xs text-dimmed">⌘/Ctrl+Enter</span>
      </div>

      <p v-if="error" class="shrink-0 text-xs text-error">{{ error }}</p>

      <!-- Live stream preview while generating: beautified as it streams in. -->
      <div v-if="generating" class="min-h-0 flex-1 overflow-auto">
        <CodeBlock :code="streamedCode || '// Generating…'" />
      </div>

      <!-- Version history -->
      <VersionHistory
        v-else
        :history="history"
        :active-version-id="record?.activeVersionId ?? null"
        @restore="onRestore"
      />
    </template>

    <!-- Code tab -->
    <CodeTab
      v-else-if="tab === 'code'"
      v-model="codeDraft"
      v-model:code-mode="codeMode"
      :active-version="activeVersion"
      :is-modified="isModified"
      @save="onSaveCode"
      @update-current="onUpdateCurrent"
    />

    <!-- Logs tab -->
    <div v-else class="min-h-0 flex-1 overflow-hidden rounded-lg border border-default bg-default/40">
      <WidgetLogPanel :entries="logs" @clear="emit('clearLogs')" />
    </div>
  </div>
</template>
