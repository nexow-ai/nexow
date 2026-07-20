<script setup lang="ts">
// Sign-out confirmation, rendered per storage mode.
//
// Cloud mode: ONE action — the work lives in the account's cloud; signing out
// cleans this device and coming back asks for the password.
// Privacy mode: two choices — the default banks the workspace under the account
// on this device first (signing back in restores it); the destructive one erases
// it without a copy (shared/public computers) behind a second, explicit confirm.
//
// Dumb component: parents own the flows; this only emits `confirm` (cloud),
// `bank` and `erase` (privacy). Driven via v-model:open.
const { t } = useI18n({ useScope: 'global' })

const props = defineProps<{ open: boolean; mode: 'cloud' | 'local'; busy?: boolean }>()
const emit = defineEmits<{ 'update:open': [boolean]; confirm: []; bank: []; erase: [] }>()

// The destructive privacy option arms a second in-modal confirm instead of
// firing straight away; re-opening always starts back at the choice step.
const eraseArmed = ref(false)
watch(
  () => props.open,
  (open) => {
    if (!open) eraseArmed.value = false
  }
)

const description = computed(() =>
  props.mode === 'cloud'
    ? t('account.security.signOutConfirm.cloudDescription')
    : t('account.security.signOutConfirm.description')
)
</script>

<template>
  <UiModal
    :open="props.open"
    :title="t('account.security.signOutConfirm.title')"
    :description="description"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <!-- Cloud mode: one action. -->
      <div v-if="props.mode === 'cloud'" class="flex flex-col gap-3">
        <p class="text-xs text-dimmed">{{ t('account.security.signOutConfirm.cloudHint') }}</p>
        <div class="flex items-center justify-end gap-2">
          <UButton
            :label="t('account.security.signOutConfirm.cancel')"
            color="neutral"
            variant="ghost"
            size="sm"
            :disabled="props.busy"
            @click="emit('update:open', false)"
          />
          <UButton
            :label="t('account.security.signOutConfirm.cloudConfirm')"
            icon="i-lucide-log-out"
            color="error"
            size="sm"
            :loading="props.busy"
            @click="emit('confirm')"
          />
        </div>
      </div>

      <!-- Privacy mode, step 2: explicit destructive confirm for erase. -->
      <div v-else-if="eraseArmed" class="flex flex-col gap-3">
        <div class="rounded-md border border-error/40 bg-error/5 p-3">
          <p class="flex items-center gap-1.5 text-sm font-medium text-error">
            <UIcon name="i-lucide-triangle-alert" class="size-4 shrink-0" />
            {{ t('account.security.signOutConfirm.eraseConfirmTitle') }}
          </p>
          <p class="mt-1 text-xs text-dimmed">{{ t('account.security.signOutConfirm.eraseConfirmHint') }}</p>
        </div>
        <div class="flex items-center justify-end gap-2">
          <UButton
            :label="t('account.security.signOutConfirm.back')"
            color="neutral"
            variant="ghost"
            size="sm"
            :disabled="props.busy"
            @click="eraseArmed = false"
          />
          <UButton
            :label="t('account.security.signOutConfirm.eraseConfirm')"
            icon="i-lucide-trash-2"
            color="error"
            size="sm"
            :loading="props.busy"
            @click="emit('erase')"
          />
        </div>
      </div>

      <!-- Privacy mode, step 1: bank-and-sign-out (default) or arm the erase. -->
      <div v-else class="flex flex-col gap-2">
        <button
          type="button"
          class="flex flex-col gap-0.5 rounded-md border border-default p-3 text-left transition hover:border-primary disabled:opacity-60"
          :disabled="props.busy"
          @click="emit('bank')"
        >
          <span class="flex items-center gap-1.5 text-sm font-medium text-highlighted">
            <UIcon name="i-lucide-log-out" class="size-4" />
            {{ t('account.security.signOutConfirm.keepTitle') }}
          </span>
          <span class="text-xs text-dimmed">{{ t('account.security.signOutConfirm.keepHint') }}</span>
        </button>

        <button
          type="button"
          class="flex flex-col gap-0.5 rounded-md border border-default p-3 text-left transition hover:border-error disabled:opacity-60"
          :disabled="props.busy"
          @click="eraseArmed = true"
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
