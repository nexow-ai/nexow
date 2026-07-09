<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useConnections } from '~/composables/connections/useConnections'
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

const { ensureLoaded } = useConnections()

// In the default (private/BYOK) AI mode, codegen needs the user's own Anthropic
// key — nothing runs on our server. Surface a guided nudge with two paths:
// add a key locally, or sign in to use platform credits.
const { mode, hasKey, setMode } = useApiKey()
const { openSettings } = useSettings()
const auth = useAuth()
const { openAuth } = useAuthModal()
const needsKey = computed(() => mode.value === 'private' && !hasKey.value)

// Version state + actions live in the composable; the panel keeps the UI refs
// (active tab, code-mode, prompt text, editor draft) and does the emitting.
// generating / streamedCode / error come from the SAME composable that runs the
// generation, so the loader + live streaming preview stay wired to it.
const versions = useWidgetVersions(() => props.widgetId)
const { record, activeVersion, isFirstPrompt, history, generating, error } = versions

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
    { value: 'prompt', label: t('widget.tabs.prompt'), icon: 'i-lucide-sparkles' },
    { value: 'code', label: t('widget.tabs.code'), icon: 'i-lucide-code' }
  ]
  if (hasCode.value) items.push({ value: 'links', label: t('widget.tabs.links'), icon: 'i-lucide-link' })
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
          icon="i-lucide-terminal"
          :label="$t('widget.tabs.logs')"
          @click="tab = 'logs'"
        />
      </UChip>
    </div>

    <!-- Prompt tab -->
    <template v-if="tab === 'prompt'">
      <!-- Keyless nudge: private/BYOK needs a local Anthropic key, or platform mode
           (free credits after sign-in). Offer both paths instead of a dead-end. -->
      <div v-if="needsKey" class="gen-nudge-orbit shrink-0 rounded-xl">
        <div class="gen-nudge rounded-[calc(0.75rem-1px)] p-2.5 text-xs">
          <div class="flex items-start gap-2">
          <span class="gen-nudge-icon flex size-8 shrink-0 items-center justify-center rounded-lg">
            <UIcon name="i-lucide-sparkles" class="size-4" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="text-[13px] font-semibold leading-snug text-highlighted">{{ $t('widget.needKey.title') }}</p>
            <p class="mt-0.5 text-[11px] leading-relaxed text-muted">{{ $t('widget.needKey.body') }}</p>
          </div>
        </div>

        <div class="mt-2.5 flex flex-col gap-2">
          <div class="gen-nudge-option rounded-lg border p-2">
            <div class="flex items-start gap-2">
              <span class="gen-nudge-option-icon gen-nudge-option-icon--key flex size-7 shrink-0 items-center justify-center rounded-md">
                <UIcon name="i-lucide-key-round" class="size-3.5" />
              </span>
              <div class="min-w-0 flex-1">
                <p class="text-[12px] font-medium text-highlighted">{{ $t('widget.needKey.optionKeyTitle') }}</p>
                <p class="mt-0.5 text-[11px] leading-snug text-dimmed">{{ $t('widget.needKey.optionKeyHint') }}</p>
                <button
                  type="button"
                  class="gen-nudge-btn gen-nudge-btn--key mt-1.5"
                  @click="openSettings('general')"
                >
                  <UIcon name="i-lucide-key-round" class="size-3.5" />
                  <span>{{ $t('widget.needKey.cta') }}</span>
                </button>
              </div>
            </div>
          </div>

          <div class="gen-nudge-divider flex items-center gap-2 text-[10px] font-medium uppercase tracking-wide text-dimmed">
            <span class="h-px flex-1 bg-default" />
            <span>{{ $t('account.auth.or') }}</span>
            <span class="h-px flex-1 bg-default" />
          </div>

          <div class="gen-nudge-option rounded-lg border p-2">
            <div class="flex items-start gap-2">
              <span
                class="gen-nudge-option-icon flex size-7 shrink-0 items-center justify-center rounded-md"
                :class="auth.isAuthenticated.value ? 'gen-nudge-option-icon--platform' : 'gen-nudge-option-icon--auth'"
              >
                <UIcon
                  :name="auth.isAuthenticated.value ? 'i-lucide-zap' : 'i-lucide-log-in'"
                  class="size-3.5"
                />
              </span>
              <div class="min-w-0 flex-1">
                <template v-if="auth.isAuthenticated.value">
                  <p class="text-[12px] font-medium text-highlighted">{{ $t('widget.needKey.optionPlatformTitle') }}</p>
                  <p class="mt-0.5 text-[11px] leading-snug text-dimmed">{{ $t('widget.needKey.optionPlatformHint') }}</p>
                  <button
                    type="button"
                    class="gen-nudge-btn gen-nudge-btn--platform mt-1.5"
                    @click="setMode('platform')"
                  >
                    <UIcon name="i-lucide-zap" class="size-3.5" />
                    <span>{{ $t('widget.needKey.platformCta') }}</span>
                  </button>
                </template>
                <template v-else>
                  <p class="text-[12px] font-medium text-highlighted">{{ $t('widget.needKey.optionAuthTitle') }}</p>
                  <p class="mt-0.5 text-[11px] leading-snug text-dimmed">{{ $t('widget.needKey.optionAuthHint') }}</p>
                  <button
                    type="button"
                    class="gen-nudge-btn gen-nudge-btn--auth mt-1.5"
                    @click="openAuth('email')"
                  >
                    <UIcon name="i-lucide-sparkles" class="size-3.5" />
                    <span>{{ $t('widget.needKey.authCta') }}</span>
                  </button>
                </template>
              </div>
            </div>
          </div>
        </div>
        </div>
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
          icon="i-lucide-wand-sparkles"
          @click="onGenerate"
        >
          <span class="flex items-center gap-1.5">
            {{ activeVersion ? $t('widget.regenerate') : $t('widget.generate') }}
            <span v-if="!generating" class="flex items-center gap-0.5">
              <UKbd value="meta" size="sm" />
              <UKbd value="enter" size="sm" />
            </span>
          </span>
        </UButton>
        <UButton
          v-if="generating"
          size="xs"
          color="neutral"
          variant="subtle"
          icon="i-lucide-square"
          :label="$t('widget.stop')"
          @click="versions.cancel()"
        />
      </div>

      <p v-if="error" class="shrink-0 text-xs text-error">{{ error }}</p>

      <!-- Live activity feed while generating: thinking, reading docs, writing. -->
      <WidgetsGenerationActivity
        v-if="generating"
        :widget-id="widgetId"
        class="min-h-40 flex-1 overflow-hidden"
      />

      <!-- Version history -->
      <WidgetsVersionHistory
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
      <WidgetsLogPanel :entries="logs" @clear="emit('clearLogs')" />
    </div>
  </div>
</template>

<style scoped>
.gen-nudge-orbit {
  position: relative;
  padding: 1px;
  overflow: hidden;
  isolation: isolate;
}

.gen-nudge-orbit::before {
  content: '';
  position: absolute;
  inset: -120%;
  background: conic-gradient(
    from 0deg,
    color-mix(in oklch, #facc15 18%, transparent),
    color-mix(in oklch, var(--ui-border) 55%, transparent) 120deg,
    color-mix(in oklch, var(--ui-border) 55%, transparent) 220deg,
    #fde047 270deg,
    #fef08a 285deg,
    #facc15 300deg,
    #fde047 315deg,
    color-mix(in oklch, var(--ui-border) 55%, transparent) 340deg,
    color-mix(in oklch, #facc15 18%, transparent) 360deg
  );
  animation: gen-nudge-orbit-spin 2.8s linear infinite;
  pointer-events: none;
  z-index: 0;
}

.gen-nudge {
  position: relative;
  z-index: 1;
  overflow: hidden;
  background-color: var(--ui-bg-elevated);
  background-image:
    radial-gradient(circle at 0% 0%, color-mix(in oklch, #facc15 12%, var(--ui-bg-elevated)), var(--ui-bg-elevated) 42%),
    radial-gradient(circle at 100% 100%, color-mix(in oklch, #b072ff 8%, var(--ui-bg-elevated)), var(--ui-bg-elevated) 48%);
  box-shadow:
    inset 0 1px 0 color-mix(in oklch, white 14%, transparent),
    0 12px 28px -18px color-mix(in oklch, #facc15 35%, transparent);
}

.gen-nudge::before {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(
    115deg,
    transparent 38%,
    color-mix(in oklch, white 12%, transparent) 50%,
    transparent 62%
  );
  transform: translateX(-120%);
  animation: gen-nudge-sheen 5.5s ease-in-out infinite;
  pointer-events: none;
  z-index: 0;
}

.gen-nudge > * {
  position: relative;
  z-index: 1;
}

.gen-nudge-icon {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 14%, var(--ui-bg-elevated));
  border: 1px solid color-mix(in oklch, var(--ui-primary) 28%, transparent);
  box-shadow: 0 6px 16px -10px color-mix(in oklch, var(--ui-primary) 60%, transparent);
}

.gen-nudge-option {
  border-color: var(--ui-border);
  background: var(--ui-bg);
}

.gen-nudge-option-icon {
  border: 1px solid transparent;
}

.gen-nudge-option-icon--key {
  color: #22d3ee;
  background: color-mix(in oklch, #22d3ee 14%, var(--ui-bg));
  border-color: color-mix(in oklch, #22d3ee 28%, transparent);
}

.gen-nudge-option-icon--auth {
  color: #b072ff;
  background: color-mix(in oklch, #b072ff 14%, var(--ui-bg));
  border-color: color-mix(in oklch, #b072ff 28%, transparent);
}

.gen-nudge-option-icon--platform {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 14%, var(--ui-bg));
  border-color: color-mix(in oklch, var(--ui-primary) 28%, transparent);
}

.gen-nudge-btn {
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.4rem 0.8rem;
  border-radius: 0.55rem;
  border: 0;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: -0.01em;
  cursor: pointer;
  transition: filter 0.2s, transform 0.2s;
}

.gen-nudge-btn::after {
  content: '';
  position: absolute;
  top: 0;
  left: -60%;
  width: 45%;
  height: 100%;
  background: linear-gradient(100deg, transparent, rgba(255, 255, 255, 0.55), transparent);
  transform: skewX(-18deg);
  animation: gen-nudge-btn-sheen 4.2s ease-in-out infinite;
  pointer-events: none;
}

.gen-nudge-btn--key {
  color: #04121b;
  background: linear-gradient(100deg, #22d3ee, #0ea5e9 42%, #06b6d4);
  box-shadow:
    0 10px 24px -12px rgba(34, 211, 238, 0.8),
    inset 0 1px 0 rgba(255, 255, 255, 0.42);
}

.gen-nudge-btn--auth {
  color: #12061f;
  background: linear-gradient(100deg, #d8b4fe, #b072ff 40%, #8b5cf6);
  box-shadow:
    0 10px 24px -12px rgba(176, 114, 255, 0.8),
    inset 0 1px 0 rgba(255, 255, 255, 0.42);
}

.gen-nudge-btn--platform {
  color: #04121b;
  background: linear-gradient(100deg, #22d3ee, #5b8cff 46%, #b072ff);
  box-shadow:
    0 10px 24px -12px rgba(91, 140, 255, 0.75),
    inset 0 1px 0 rgba(255, 255, 255, 0.42);
}

.gen-nudge-btn:hover {
  filter: brightness(1.08);
  transform: translateY(-1px);
}

.gen-nudge-btn:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--ui-primary) 80%, white);
  outline-offset: 2px;
}

@keyframes gen-nudge-orbit-spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes gen-nudge-sheen {
  0%, 58% {
    transform: translateX(-120%);
  }
  78%, 100% {
    transform: translateX(120%);
  }
}

@keyframes gen-nudge-btn-sheen {
  0%, 62% {
    left: -60%;
  }
  84%, 100% {
    left: 130%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .gen-nudge-orbit::before,
  .gen-nudge::before,
  .gen-nudge-btn::after {
    animation: none !important;
  }

  .gen-nudge-btn:hover {
    transform: none;
  }
}
</style>
