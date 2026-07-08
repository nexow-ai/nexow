<script setup lang="ts">
// Reconcile prompt: shown when this device and the cloud diverge — a first
// sign-in on a device that already has its own data, or a push that lost the CAS
// race. Driven by useSync().reconcile; the user chooses which side wins.
const { t } = useI18n()
const sync = useSync()

const busy = ref(false)
const open = computed(() => !!sync.reconcile.value)

async function useThisDevice() {
  busy.value = true
  await sync.resolveUseThisDevice()
  busy.value = false
}
async function useCloud() {
  busy.value = true
  await sync.resolveUseCloud()
  // On success the page reloads; if not, drop the busy state.
  busy.value = false
}
</script>

<template>
  <UiModal
    :open="open"
    :title="t('account.security.sync.reconcileTitle')"
    :description="t('account.security.sync.reconcileDescription')"
    :dismissible="false"
    @update:open="(v: boolean) => { if (!v) sync.dismissReconcile() }"
  >
    <template #body>
      <div class="flex flex-col gap-2">
        <button
          type="button"
          class="flex flex-col gap-0.5 rounded-md border border-default p-3 text-left transition hover:border-primary disabled:opacity-60"
          :disabled="busy"
          @click="useThisDevice"
        >
          <span class="flex items-center gap-1.5 text-sm font-medium text-highlighted">
            <UIcon name="i-lucide-monitor" class="size-4" />
            {{ t('account.security.sync.useThisDevice') }}
          </span>
          <span class="text-xs text-dimmed">{{ t('account.security.sync.useThisDeviceHint') }}</span>
        </button>

        <button
          type="button"
          class="flex flex-col gap-0.5 rounded-md border border-default p-3 text-left transition hover:border-primary disabled:opacity-60"
          :disabled="busy"
          @click="useCloud"
        >
          <span class="flex items-center gap-1.5 text-sm font-medium text-highlighted">
            <UIcon name="i-lucide-cloud" class="size-4" />
            {{ t('account.security.sync.useCloud') }}
          </span>
          <span class="text-xs text-dimmed">{{ t('account.security.sync.useCloudHint') }}</span>
        </button>

        <UButton
          :label="t('account.security.sync.dismiss')"
          color="neutral"
          variant="ghost"
          size="xs"
          class="mx-auto"
          :disabled="busy"
          @click="sync.dismissReconcile()"
        />
      </div>
    </template>
  </UiModal>
</template>
