<script setup lang="ts">
// Sign-out choice: keep this device's local data, or erase it (shared/public
// computer). Keeping is the safe default — a plain sign-out never wipes widgets; this
// makes the "remove from this device" path explicit and deliberate. Driven by the
// parent (AccountPanel) via v-model:open; actions emit `keep` / `clear`.
const { t } = useI18n()

const props = defineProps<{ open: boolean; busy?: boolean }>()
const emit = defineEmits<{ 'update:open': [boolean]; keep: []; clear: [] }>()
</script>

<template>
  <UiModal
    :open="props.open"
    :title="t('account.security.signOutConfirm.title')"
    :description="t('account.security.signOutConfirm.description')"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div class="flex flex-col gap-2">
        <button
          type="button"
          class="flex flex-col gap-0.5 rounded-md border border-default p-3 text-left transition hover:border-primary disabled:opacity-60"
          :disabled="props.busy"
          @click="emit('keep')"
        >
          <span class="flex items-center gap-1.5 text-sm font-medium text-highlighted">
            <UIcon name="i-lucide-monitor-check" class="size-4" />
            {{ t('account.security.signOutConfirm.keepTitle') }}
          </span>
          <span class="text-xs text-dimmed">{{ t('account.security.signOutConfirm.keepHint') }}</span>
        </button>

        <button
          type="button"
          class="flex flex-col gap-0.5 rounded-md border border-default p-3 text-left transition hover:border-error disabled:opacity-60"
          :disabled="props.busy"
          @click="emit('clear')"
        >
          <span class="flex items-center gap-1.5 text-sm font-medium text-error">
            <UIcon name="i-lucide-trash-2" class="size-4" />
            {{ t('account.security.signOutConfirm.clearTitle') }}
          </span>
          <span class="text-xs text-dimmed">{{ t('account.security.signOutConfirm.clearHint') }}</span>
        </button>

        <UButton
          :label="t('account.security.signOutConfirm.cancel')"
          color="neutral"
          variant="ghost"
          size="xs"
          class="mx-auto"
          :disabled="props.busy"
          @click="emit('update:open', false)"
        />
      </div>
    </template>
  </UiModal>
</template>
