<script setup lang="ts">
// The Claude venue's detail body (Connections → AI → Claude): the AI provider mode,
// the codegen model and the user's own Anthropic key. Moved here from Settings →
// General, which now only points at it.
//
// "Private" mode runs codegen with the user's own Anthropic key, straight from the
// browser (see useApiKey / useAnthropicStream). "Platform" mode uses Nexow's
// server-side keys and requires sign-in. The key is NOT a stored Connection, so the
// venue's generic add-connection form is replaced by this.

import { CODEGEN_MODELS } from '~/codegen/config'
import { storageModeRef } from '~/sync/mode'
import { BUILDER_PROVIDERS, BUILDER_PROVIDER_IDS, type BuilderProviderId } from '~/codegen/builderProviders'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { mode, model, apiKey, hasKey, setMode, setModel, setKey, clearKey, validateKey } = useApiKey()
// Where the key is sealed depends on the storage mode: this browser only (privacy
// mode) or the account vault (cloud) — the note has to say which.
const storage = storageModeRef()
// --- build with: Claude, or another provider's model on its own key (private mode) ---
const { builderProvider, providerModel, privateReady, setBuilderProvider, setProviderModel, whenProviderReady } = useBuilderProvider()
const { openVenueConnector } = useVenueConnectorLink()
onMounted(() => { void whenProviderReady() })
const builderSpec = computed(() => (builderProvider.value === 'anthropic' ? null : BUILDER_PROVIDERS[builderProvider.value]))
const onClaude = computed(() => !builderSpec.value)
const builderItems = computed(() =>
  BUILDER_PROVIDER_IDS.map((id) => ({
    value: id,
    label: id === 'anthropic' ? t('settings.general.ai.builderClaude') : BUILDER_PROVIDERS[id].label
  }))
)
const selectedBuilder = computed({
  get: () => builderProvider.value,
  set: (id: BuilderProviderId) => {
    setBuilderProvider(id)
    void whenProviderReady()
  }
})
// The model field commits on blur/enter so a half-typed id never becomes the model.
const modelDraft = ref('')
watch(providerModel, (m) => { modelDraft.value = m ?? '' }, { immediate: true })
function commitProviderModel() {
  if (builderSpec.value) setProviderModel(builderProvider.value, modelDraft.value)
  modelDraft.value = providerModel.value ?? ''
}

const privacyNoteKey = computed(() =>
  storage.value === 'local' ? 'settings.general.ai.privacyNote' : 'settings.general.ai.privacyNoteCloud'
)

// --- model ---
const modelItems = CODEGEN_MODELS.map(m => ({ label: m.label, value: m.id }))
const selectedModel = computed({
  get: () => model.value,
  set: (id: string) => { setModel(id) }
})
const modelHint = computed(() => CODEGEN_MODELS.find(m => m.id === model.value)?.hint ?? '')

// --- key ---
const keyDraft = ref('')
const busy = ref(false)
const testState = ref<'idle' | 'ok' | 'fail'>('idle')
const testError = ref('')
const saveError = ref('')
const justSaved = ref(false)

// Mirror the stored key (it's the user's own, already in this browser's
// IndexedDB) into the field so a saved key renders as dots instead of looking
// empty after a refresh. Hydration is async; the !keyDraft guard avoids
// clobbering anything the user is mid-typing.
watch(apiKey, (val) => { if (val && !keyDraft.value) keyDraft.value = val }, { immediate: true })

watch(keyDraft, () => { testState.value = 'idle'; testError.value = ''; saveError.value = '' })

// Nothing to save when the field is empty or matches the stored key verbatim.
const canSave = computed(() => {
  const v = keyDraft.value.trim()
  return !!v && v !== apiKey.value
})

async function save() {
  busy.value = true
  saveError.value = ''
  try {
    await setKey(keyDraft.value)
    // Keep the (trimmed) key in the field so it stays shown as dots.
    keyDraft.value = keyDraft.value.trim()
    justSaved.value = true
    setTimeout(() => { justSaved.value = false }, 1500)
  } catch (e) {
    // The seal can fail (IndexedDB evicted, a device vault that won't unlock) —
    // say so here rather than leaving an unhandled rejection behind a Save that
    // appears to do nothing.
    saveError.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

async function clear() {
  busy.value = true
  try {
    await clearKey()
    keyDraft.value = ''
    testState.value = 'idle'
  } finally {
    busy.value = false
  }
}

async function test() {
  busy.value = true
  testState.value = 'idle'
  testError.value = ''
  try {
    await validateKey(keyDraft.value.trim() || undefined)
    testState.value = 'ok'
  } catch (e) {
    testState.value = 'fail'
    testError.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <!-- Mode: who runs (and pays for) generation -->
    <div class="flex flex-col gap-1.5">
      <span class="px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
        {{ t('settings.general.ai.title') }}
      </span>
      <button
        type="button"
        class="flex items-start gap-2 rounded-md border px-2 py-1.5 text-left transition-colors"
        :class="mode === 'private' ? 'border-primary bg-primary/5' : 'border-default hover:bg-elevated'"
        @click="setMode('private')"
      >
        <UIcon
          :name="mode === 'private' ? 'i-lucide-circle-check' : 'i-lucide-circle'"
          class="mt-0.5 size-4 shrink-0"
          :class="mode === 'private' ? 'text-primary' : 'text-dimmed'"
        />
        <span class="flex flex-col">
          <span class="text-xs font-medium text-highlighted">{{ t('settings.general.ai.modePrivate') }}</span>
          <span class="text-[11px] text-muted">{{ t('settings.general.ai.modePrivateHint') }}</span>
        </span>
      </button>

      <button
        type="button"
        :disabled="!auth.isAuthenticated.value"
        class="flex items-start gap-2 rounded-md border px-2 py-1.5 text-left transition-colors"
        :class="[
          mode === 'platform'
            ? 'border-primary bg-primary/5'
            : auth.isAuthenticated.value
              ? 'border-default hover:bg-elevated'
              : 'border-dashed border-default opacity-60',
        ]"
        @click="setMode('platform')"
      >
        <UiNexowMarkIcon class="mt-0.5" />
        <span class="flex flex-col">
          <span
            class="text-xs font-medium"
            :class="mode === 'platform' || auth.isAuthenticated.value ? 'text-highlighted' : 'text-muted'"
          >
            {{ t('settings.general.ai.modePlatform') }}
          </span>
          <span class="text-[11px]" :class="mode === 'platform' ? 'text-muted' : 'text-dimmed'">
            {{ auth.isAuthenticated.value ? t('settings.general.ai.modePlatformHint') : t('settings.general.ai.modePlatformSoon') }}
          </span>
        </span>
      </button>
    </div>

    <!-- Build with (private mode): Claude, or DeepSeek / Grok / OpenRouter on their own key -->
    <div v-if="mode === 'private'" class="flex flex-col gap-1">
      <label class="px-0.5 text-[11px] font-medium text-muted" for="builder-provider">
        {{ t('settings.general.ai.builderTitle') }}
      </label>
      <USelect id="builder-provider" v-model="selectedBuilder" :items="builderItems" size="xs" class="w-full" />
      <p class="px-0.5 text-[11px] text-dimmed">{{ t('settings.general.ai.builderHint') }}</p>

      <template v-if="builderSpec">
        <label class="mt-1 px-0.5 text-[11px] font-medium text-muted" for="builder-model">
          {{ t('settings.general.ai.builderModel') }}
        </label>
        <UInput
          id="builder-model"
          v-model="modelDraft"
          list="builder-model-suggestions"
          autocomplete="off"
          size="xs"
          class="w-full font-mono"
          @blur="commitProviderModel"
          @keydown.enter.prevent="commitProviderModel"
        />
        <datalist id="builder-model-suggestions">
          <option v-for="m in builderSpec.models" :key="m" :value="m" />
        </datalist>
        <p class="px-0.5 text-[11px] text-dimmed">{{ t('settings.general.ai.builderModelHint', { name: builderSpec.label }) }}</p>

        <div
          v-if="!privateReady"
          class="mt-1 flex items-start justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5"
        >
          <span class="text-[11px] leading-4 text-toned">{{ t('settings.general.ai.builderNeedsKey', { name: builderSpec.label }) }}</span>
          <UButton
            size="3xs"
            color="warning"
            variant="soft"
            class="shrink-0"
            :label="t('settings.general.ai.builderAddKey', { name: builderSpec.label })"
            @click="openVenueConnector(builderSpec.venueId)"
          />
        </div>
        <p class="flex items-start gap-1 px-0.5 text-[11px] text-dimmed">
          <UIcon name="i-lucide-info" class="mt-0.5 size-3 shrink-0" />
          <span>{{ t('settings.general.ai.builderCaveat') }}</span>
        </p>
      </template>
    </div>

    <!-- Claude model: platform mode, and private mode when building with Claude -->
    <div v-if="mode === 'platform' || onClaude" class="flex flex-col gap-1">
      <label class="px-0.5 text-[11px] font-medium text-muted" for="anthropic-model">
        {{ t('settings.general.ai.modelLabel') }}
      </label>
      <USelect id="anthropic-model" v-model="selectedModel" :items="modelItems" size="xs" class="w-full" />
      <p class="px-0.5 text-[11px] text-dimmed">{{ modelHint }}</p>
    </div>

    <!-- Anthropic API key (private mode, building with Claude) -->
    <div v-if="mode === 'private' && onClaude" class="flex flex-col gap-1.5 rounded-lg border border-default p-2">
      <label class="text-[11px] font-medium text-muted" for="anthropic-key">
        {{ t('settings.general.ai.keyLabel') }}
      </label>
      <UInput
        id="anthropic-key"
        v-model="keyDraft"
        type="password"
        autocomplete="off"
        :placeholder="t('settings.general.ai.keyPlaceholder')"
        size="xs"
        class="w-full font-mono"
      />

      <div class="flex flex-wrap items-center gap-1">
        <UButton
          :label="t('settings.general.ai.save')"
          icon="i-lucide-check"
          size="xs"
          color="primary"
          variant="solid"
          :loading="busy"
          :disabled="!canSave"
          @click="save"
        />
        <UButton
          :label="t('settings.general.ai.test')"
          icon="i-lucide-plug"
          size="xs"
          color="neutral"
          variant="subtle"
          :loading="busy"
          :disabled="!keyDraft.trim() && !hasKey"
          @click="test"
        />
        <UButton
          v-if="hasKey"
          :label="t('settings.general.ai.clear')"
          icon="i-lucide-trash-2"
          size="xs"
          color="error"
          variant="ghost"
          :disabled="busy"
          @click="clear"
        />
      </div>

      <!-- Status line -->
      <p v-if="saveError" class="flex items-center gap-1 text-[11px] text-error">
        <UIcon name="i-lucide-circle-x" class="size-3.5 shrink-0" />
        <span>{{ t('widget.keyModal.saveFailed') }}: {{ saveError }}</span>
      </p>
      <p v-else-if="justSaved" class="flex items-center gap-1 text-[11px] text-primary">
        <UIcon name="i-lucide-check" class="size-3.5" /> {{ t('settings.general.ai.saved') }}
      </p>
      <p v-else-if="testState === 'ok'" class="flex items-center gap-1 text-[11px] text-success">
        <UIcon name="i-lucide-circle-check" class="size-3.5" /> {{ t('settings.general.ai.testOk') }}
      </p>
      <p v-else-if="testState === 'fail'" class="flex items-center gap-1 text-[11px] text-error">
        <UIcon name="i-lucide-circle-x" class="size-3.5 shrink-0" />
        <span>{{ t('settings.general.ai.testFail') }}<template v-if="testError">: {{ testError }}</template></span>
      </p>
      <p v-else-if="hasKey" class="flex items-center gap-1 text-[11px] text-muted">
        <UIcon name="i-lucide-key-round" class="size-3.5" /> {{ t('settings.general.ai.stored') }}
      </p>

      <p class="text-[11px] text-dimmed">{{ t(privacyNoteKey) }}</p>
      <a
        href="https://console.anthropic.com/settings/keys"
        target="_blank"
        rel="noopener noreferrer"
        class="inline-flex w-fit items-center gap-1 text-[11px] text-primary hover:underline"
      >
        {{ t('settings.general.ai.getKey') }}
        <UIcon name="i-lucide-external-link" class="size-3 shrink-0" />
      </a>
    </div>
  </div>
</template>
