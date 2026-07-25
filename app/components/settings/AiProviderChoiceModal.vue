<script setup lang="ts">
// Required first-sign-in choice when the user already has a local Anthropic key.
// Driven by useAiProviderPrompt(); waits until claim-username / sync reconcile finish.
const { t } = useI18n({ useScope: 'global' })
const { open, choose } = useAiProviderPrompt()

const busy = ref(false)

async function pick(mode: 'private' | 'platform') {
  busy.value = true
  choose(mode)
  busy.value = false
}
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="t('settings.general.ai.providerChoiceTitle')"
    :description="t('settings.general.ai.providerChoiceDescription')"
    :dismissible="false"
    :close="false"
  >
    <template #body>
      <div class="flex flex-col gap-2">
        <button
          type="button"
          class="flex cursor-pointer flex-col gap-0.5 rounded-md border border-default p-3 text-left transition hover:border-primary disabled:cursor-default disabled:opacity-60"
          :disabled="busy"
          @click="pick('private')"
        >
          <span class="flex items-center gap-1.5 text-sm font-medium text-highlighted">
            <UIcon name="i-lucide-key-round" class="size-4" />
            {{ t('settings.general.ai.providerChoicePrivate') }}
          </span>
          <span class="text-xs text-dimmed">{{ t('settings.general.ai.providerChoicePrivateHint') }}</span>
        </button>

        <button
          type="button"
          class="flex cursor-pointer flex-col gap-0.5 rounded-md border border-default p-3 text-left transition hover:border-primary disabled:cursor-default disabled:opacity-60"
          :disabled="busy"
          @click="pick('platform')"
        >
          <span class="flex items-center gap-1.5 text-sm font-medium text-highlighted">
            <UiNexowMarkIcon class="size-4" />
            {{ t('settings.general.ai.providerChoicePlatform') }}
          </span>
          <span class="text-xs text-dimmed">{{ t('settings.general.ai.providerChoicePlatformHint') }}</span>
        </button>
      </div>
    </template>
  </UiModal>
</template>
