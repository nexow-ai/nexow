<script setup lang="ts">
// Lightweight modal for adding a private Anthropic key from the widget chat gate.
// Saves it (this browser, or the account vault in cloud mode), switches to private
// mode, and closes — no trip to the Claude connector.
import { storageModeRef } from '~/sync/mode'

const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{ saved: [] }>()

const { apiKey, hasKey, setKey, setMode, validateKey } = useApiKey()
const storage = storageModeRef()
const privacyNoteKey = computed(() =>
  storage.value === 'local' ? 'settings.general.ai.privacyNote' : 'settings.general.ai.privacyNoteCloud'
)

const keyDraft = ref('')
const busy = ref(false)
const testState = ref<'idle' | 'ok' | 'fail'>('idle')
const testError = ref('')
/** Why the last Save didn't take. Cleared by typing, as the test result is. */
const saveError = ref('')

watch(apiKey, (val) => { if (val && !keyDraft.value) keyDraft.value = val }, { immediate: true })
watch(keyDraft, () => { testState.value = 'idle'; testError.value = ''; saveError.value = '' })
watch(open, (isOpen) => {
  if (!isOpen) return
  testState.value = 'idle'
  testError.value = ''
  saveError.value = ''
  if (apiKey.value && !keyDraft.value) keyDraft.value = apiKey.value
})

const canSave = computed(() => !!keyDraft.value.trim())

async function save() {
  const trimmed = keyDraft.value.trim()
  if (!trimmed) return
  busy.value = true
  saveError.value = ''
  try {
    await setKey(trimmed)
    setMode('private')
    keyDraft.value = trimmed
    open.value = false
    emit('saved')
  } catch (e) {
    // The seal can fail (IndexedDB closed by a private-window eviction, a device
    // vault that won't unlock). Staying open and not claiming private mode was
    // already right; without this the reason left as an unhandled rejection and
    // the user pressed Save on a modal that just sat there.
    saveError.value = e instanceof Error ? e.message : String(e)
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
  <UiModal
    v-model:open="open"
    :title="$t('widget.keyModal.title')"
    :description="$t('widget.keyModal.description')"
  >
    <template #body>
      <div class="flex flex-col gap-2">
        <label class="text-xs font-medium text-muted" for="widget-anthropic-key">
          {{ $t('settings.general.ai.keyLabel') }}
        </label>
        <UInput
          id="widget-anthropic-key"
          v-model="keyDraft"
          type="password"
          autocomplete="off"
          :placeholder="$t('settings.general.ai.keyPlaceholder')"
          size="sm"
          class="w-full font-mono"
        />

        <div class="flex flex-wrap items-center gap-1">
          <UButton
            :label="$t('widget.keyModal.save')"
            icon="i-lucide-check"
            size="xs"
            color="primary"
            :loading="busy"
            :disabled="!canSave"
            @click="save"
          />
          <UButton
            :label="$t('settings.general.ai.test')"
            icon="i-lucide-plug"
            size="xs"
            color="neutral"
            variant="subtle"
            :loading="busy"
            :disabled="!keyDraft.trim() && !hasKey"
            @click="test"
          />
        </div>

        <p v-if="saveError" class="flex items-center gap-1 text-xs text-error">
          <UIcon name="i-lucide-circle-x" class="size-3.5 shrink-0" />
          <span>{{ $t('widget.keyModal.saveFailed') }}: {{ saveError }}</span>
        </p>

        <p v-if="testState === 'ok'" class="flex items-center gap-1 text-xs text-success">
          <UIcon name="i-lucide-circle-check" class="size-3.5" /> {{ $t('settings.general.ai.testOk') }}
        </p>
        <p v-else-if="testState === 'fail'" class="flex items-center gap-1 text-xs text-error">
          <UIcon name="i-lucide-circle-x" class="size-3.5 shrink-0" />
          <span>{{ $t('settings.general.ai.testFail') }}<template v-if="testError">: {{ testError }}</template></span>
        </p>

        <p class="text-xs text-dimmed">{{ $t(privacyNoteKey) }}</p>
        <a
          href="https://console.anthropic.com/settings/keys"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex w-fit items-center gap-1 text-xs text-primary hover:underline"
        >
          {{ $t('settings.general.ai.getKey') }}
          <UIcon name="i-lucide-external-link" class="size-3" />
        </a>
      </div>
    </template>
  </UiModal>
</template>
