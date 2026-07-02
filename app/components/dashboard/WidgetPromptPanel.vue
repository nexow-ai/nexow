<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useConnectors } from '~/composables/connections/useConnectors'
import { isDefaultWidgetTitle, type Widget } from '~/composables/widgets/useDashboards'
import { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'
import { type WidgetLogEntry } from '~/widgets/db'

const props = withDefaults(
  defineProps<{
    widgetId: string
    widgetTitle: string
    logs?: WidgetLogEntry[]
    siblings?: Widget[]
    /** Prefill the Links tab's new-link target (canvas "Link to…" gesture). */
    linkTargetId?: string
  }>(),
  { logs: () => [], siblings: () => [] }
)

const { t } = useI18n()
// `savedVersion` distinguishes a real code change (new version) from a plain
// restore, so the host only snapshots the widget to the library when it changed.
// `rename` carries an auto-generated title back to the host on the first prompt.
const emit = defineEmits<{
  generated: [opts?: { savedVersion?: boolean }]
  rename: [title: string]
  clearLogs: []
  linkConsumed: []
  linkGenerated: []
}>()

const { ensureLoaded } = useConnectors()

// In the default (private/BYOK) AI mode, codegen needs the user's own Anthropic
// key — nothing runs on our server. Surface a guided nudge to add it instead of
// letting the first generation fail with a raw error.
const { mode, hasKey } = useApiKey()
const { openSettings } = useSettings()
const needsKey = computed(() => mode.value === 'private' && !hasKey.value)

// Version state + actions live in the composable; the panel keeps the UI refs
// (active tab, code-mode, prompt text, editor draft) and does the emitting.
// generating / streamedCode / error come from the SAME composable that runs the
// generation, so the loader + live streaming preview stay wired to it.
const versions = useWidgetVersions(() => props.widgetId)
const { record, activeVersion, isFirstPrompt, history, generating, streamedCode, error } = versions

const tab = ref<'prompt' | 'code' | 'logs' | 'links'>('prompt')
const codeMode = ref<'view' | 'edit'>('view')
const promptText = ref('')
const codeDraft = ref('')

// Jump straight to the Links tab when the canvas requests a link to a target.
watch(
  () => props.linkTargetId,
  (id) => {
    if (id) tab.value = 'links'
  },
  { immediate: true }
)

// True while we're deriving an automatic title (before code generation starts),
// so the button keeps its loading state across both async steps.
const naming = ref(false)
const busy = computed(() => generating.value || naming.value)

// A brand-new widget has no generated code yet — show only Prompt + Code and
// hide Links/Logs until there's something to link to or log.
const hasCode = computed(() => !!activeVersion.value)

// Prompt/Code tab buttons (Logs is rendered separately so it can carry the
// error-count chip).
const tabItems = computed(() => {
  const items = [
    { value: 'prompt', label: t('widget.tabs.prompt') },
    { value: 'code', label: t('widget.tabs.code') }
  ]
  if (hasCode.value) items.push({ value: 'links', label: t('widget.tabs.links') })
  return items
})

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
  <div class="flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-2 text-sm">
    <!-- Tabs -->
    <div class="flex shrink-0 gap-1">
      <UiSegmentedControl
        :model-value="tab"
        :items="tabItems"
        @update:model-value="tab = $event as 'prompt' | 'code' | 'links'"
      />
      <UChip v-if="hasCode" :show="logErrorCount > 0" color="error" size="sm" :inset="true">
        <UButton
          size="xs"
          :variant="tab === 'logs' ? 'soft' : 'ghost'"
          :color="tab === 'logs' ? 'primary' : 'neutral'"
          :label="$t('widget.tabs.logs')"
          @click="tab = 'logs'"
        />
      </UChip>
    </div>

    <!-- Prompt tab -->
    <template v-if="tab === 'prompt'">
      <!-- Keyless nudge: in private/BYOK mode generation runs in the browser with
           the user's own Anthropic key. Guide them to add it (no server, no auth). -->
      <div
        v-if="needsKey"
        class="shrink-0 rounded-lg border border-primary/30 bg-primary/5 p-2 text-xs"
      >
        <p class="font-medium text-highlighted">{{ $t('widget.needKey.title') }}</p>
        <p class="mt-0.5 text-muted">{{ $t('widget.needKey.body') }}</p>
        <UButton
          class="mt-1.5"
          size="xs"
          color="primary"
          variant="solid"
          icon="i-lucide-key-round"
          :label="$t('widget.needKey.cta')"
          @click="openSettings('general')"
        />
      </div>

      <textarea
        v-model="promptText"
        :disabled="busy"
        :placeholder="$t('widget.promptPlaceholder')"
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
          :label="activeVersion ? $t('widget.regenerate') : $t('widget.generate')"
          icon="i-lucide-wand-sparkles"
          @click="onGenerate"
        />
        <UButton
          v-if="generating"
          size="xs"
          color="neutral"
          variant="subtle"
          icon="i-lucide-square"
          :label="$t('widget.stop')"
          @click="versions.cancel()"
        />
        <span v-else class="flex items-center gap-0.5">
          <UKbd value="meta" size="sm" />
          <UKbd value="enter" size="sm" />
        </span>
      </div>

      <p v-if="error" class="shrink-0 text-xs text-error">{{ error }}</p>

      <!-- Live stream preview while generating: beautified as it streams in. -->
      <div v-if="generating" class="min-h-40 flex-1 overflow-auto">
        <CodeBlock :code="streamedCode || $t('widget.generatingComment')" />
      </div>

      <!-- Version history -->
      <DashboardVersionHistory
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

    <!-- Links tab -->
    <LinksTab
      v-else-if="tab === 'links'"
      :widget-id="widgetId"
      :widget-title="widgetTitle"
      :siblings="siblings"
      :prefill-target-id="linkTargetId"
      @consumed="emit('linkConsumed')"
      @generated="emit('linkGenerated')"
    />

    <!-- Logs tab -->
    <div v-else class="min-h-40 flex-1 overflow-hidden rounded-lg border border-default bg-default/40">
      <DashboardWidgetLogPanel :entries="logs" @clear="emit('clearLogs')" />
    </div>
  </div>
</template>
