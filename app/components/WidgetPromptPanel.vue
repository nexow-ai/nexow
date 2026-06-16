<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useWidgetAI } from '~/composables/useWidgetAI'
import { useConnectors } from '~/composables/useConnectors'
import {
  addVersion,
  getWidgetRecord,
  setActiveVersion,
  updateVersionCode,
  type WidgetRecord,
  type WidgetVersion,
  type WidgetLogEntry
} from '~/utils/widgetDb'

const props = withDefaults(defineProps<{ widgetId: string; logs?: WidgetLogEntry[] }>(), {
  logs: () => []
})
// `savedVersion` distinguishes a real code change (new version) from a plain
// restore, so the host only snapshots the widget to the library when it changed.
const emit = defineEmits<{ generated: [opts?: { savedVersion?: boolean }]; clearLogs: [] }>()

const { generating, streamedCode, error, generate } = useWidgetAI()
const { ensureLoaded, providerInfo } = useConnectors()

const record = ref<WidgetRecord | null>(null)
const tab = ref<'prompt' | 'code' | 'logs'>('prompt')
const codeMode = ref<'view' | 'edit'>('view')
const promptText = ref('')
const codeDraft = ref('')

const activeVersion = computed<WidgetVersion | null>(() => {
  const r = record.value
  if (!r || !r.activeVersionId) return null
  return r.versions.find((v) => v.id === r.activeVersionId) ?? null
})

// Newest first for display.
const history = computed(() => (record.value ? [...record.value.versions].reverse() : []))

const logErrorCount = computed(() => props.logs.filter((l) => l.level === 'error').length)

// The editor has unsaved changes vs. the active version's stored code.
const isModified = computed(() => codeDraft.value !== (activeVersion.value?.code ?? ''))

async function refresh() {
  record.value = (await getWidgetRecord(props.widgetId)) ?? null
  codeDraft.value = activeVersion.value?.code ?? ''
}

onMounted(() => {
  refresh()
  ensureLoaded()
})

async function onGenerate() {
  const text = promptText.value.trim()
  if (!text || generating.value) return
  try {
    const code = await generate({
      prompt: text,
      previousCode: activeVersion.value?.code,
      history: record.value?.versions.map((v) => ({ prompt: v.prompt })),
      providers: providerInfo()
    })
    await addVersion(props.widgetId, {
      prompt: text,
      code,
      parentId: record.value?.activeVersionId ?? undefined
    })
    promptText.value = ''
    await refresh()
    emit('generated', { savedVersion: true })
  } catch {
    // error surfaced via `error`
  }
}

async function restore(versionId: string) {
  await setActiveVersion(props.widgetId, versionId)
  await refresh()
  emit('generated')
}

async function saveCode() {
  if (!codeDraft.value.trim() || !isModified.value) return
  await addVersion(props.widgetId, {
    prompt: activeVersion.value?.prompt ?? '(manual edit)',
    code: codeDraft.value,
    parentId: record.value?.activeVersionId ?? undefined
  })
  await refresh()
  emit('generated', { savedVersion: true })
}

// Overwrite the active version's code in place (no new history entry).
async function updateCurrent() {
  const versionId = record.value?.activeVersionId
  if (!versionId || !codeDraft.value.trim() || !isModified.value) return
  await updateVersionCode(props.widgetId, versionId, codeDraft.value)
  await refresh()
  emit('generated', { savedVersion: true })
}

function shortTime(ts: number): string {
  return new Date(ts).toLocaleString()
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-2 p-2 text-sm">
    <!-- Tabs -->
    <div class="flex shrink-0 gap-1">
      <UButton
        size="xs"
        :variant="tab === 'prompt' ? 'soft' : 'ghost'"
        :color="tab === 'prompt' ? 'primary' : 'neutral'"
        label="Prompt"
        @click="tab = 'prompt'"
      />
      <UButton
        size="xs"
        :variant="tab === 'code' ? 'soft' : 'ghost'"
        :color="tab === 'code' ? 'primary' : 'neutral'"
        label="Code"
        @click="tab = 'code'"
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
        :disabled="generating"
        placeholder="Describe the widget — e.g. 'BTC/USDT 1h candlestick chart with a 20-period moving average'"
        class="h-20 shrink-0 resize-none rounded-lg border border-default bg-default/40 p-2 text-sm outline-none focus:border-primary/60"
        @keydown.enter.meta.prevent="onGenerate"
        @keydown.enter.ctrl.prevent="onGenerate"
      />
      <div class="flex shrink-0 items-center gap-2">
        <UButton
          size="xs"
          color="primary"
          :loading="generating"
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
      <div v-else class="flex min-h-0 flex-1 flex-col">
        <div class="mb-1 shrink-0 text-xs font-medium text-muted">History</div>
        <div class="min-h-0 flex-1 overflow-auto">
          <p v-if="!history.length" class="text-xs text-dimmed">No versions yet.</p>
          <button
            v-for="v in history"
            :key="v.id"
            class="mb-1 w-full rounded-md border px-2 py-1.5 text-left transition-colors"
            :class="v.id === record?.activeVersionId
              ? 'border-primary/60 bg-primary/10'
              : 'border-default hover:bg-default/50'"
            @click="restore(v.id)"
          >
            <div class="truncate text-xs text-highlighted">{{ v.prompt }}</div>
            <div class="text-[10px] text-dimmed">{{ shortTime(v.createdAt) }}</div>
          </button>
        </div>
      </div>
    </template>

    <!-- Code tab -->
    <template v-else-if="tab === 'code'">
      <div class="flex shrink-0 items-center gap-1">
        <UButton
          size="xs"
          icon="i-lucide-eye"
          :variant="codeMode === 'view' ? 'soft' : 'ghost'"
          :color="codeMode === 'view' ? 'primary' : 'neutral'"
          label="View"
          @click="codeMode = 'view'"
        />
        <UButton
          size="xs"
          icon="i-lucide-pencil"
          :variant="codeMode === 'edit' ? 'soft' : 'ghost'"
          :color="codeMode === 'edit' ? 'primary' : 'neutral'"
          label="Edit"
          @click="codeMode = 'edit'"
        />
      </div>

      <!-- View: beautified, read-only -->
      <div v-if="codeMode === 'view'" class="min-h-0 flex-1 overflow-auto">
        <CodeBlock v-if="codeDraft.trim()" :code="codeDraft" />
        <p v-else class="text-xs text-dimmed">
          No code yet. Generate a widget, or switch to Edit to write the module.
        </p>
      </div>

      <!-- Edit: CodeMirror editor (highlighting, search, undo) + save -->
      <template v-else>
        <CodeEditor v-model="codeDraft" />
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
              label="Update current version"
              :disabled="!activeVersion || !codeDraft.trim()"
              @click="updateCurrent"
            />
            <UButton
              size="xs"
              color="primary"
              icon="i-lucide-save"
              label="Save as new version"
              :disabled="!codeDraft.trim()"
              @click="saveCode"
            />
          </div>
        </Transition>
      </template>
    </template>

    <!-- Logs tab -->
    <div v-else class="min-h-0 flex-1 overflow-hidden rounded-lg border border-default bg-default/40">
      <WidgetLogPanel :entries="logs" @clear="emit('clearLogs')" />
    </div>
  </div>
</template>
