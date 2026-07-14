<script setup lang="ts">
// The dashboard is auth-walled and cloud-hydrated: the boot state (driven by the
// supabase-auth plugin) decides what this route shows. While 'pending'/'hydrating'
// the boot splash is still covering the page, so those states render an empty
// stage rather than a flash of workspace-without-data.
const { t } = useI18n()
const { bootState, bootError, retryBoot } = useAppBoot()
</script>

<template>
  <AppWorkspace v-if="bootState === 'ready'" />
  <AccountAuthWall v-else-if="bootState === 'wall'" />
  <div
    v-else-if="bootState === 'error'"
    class="fixed inset-0 flex flex-col items-center justify-center gap-4 px-6 text-center"
  >
    <UIcon name="i-lucide-cloud-off" class="size-8 text-muted" />
    <div class="space-y-1">
      <p class="text-base font-semibold text-highlighted">{{ t('account.boot.errorTitle') }}</p>
      <p class="mx-auto max-w-sm text-sm text-muted">{{ bootError || t('account.boot.errorSubtitle') }}</p>
    </div>
    <UButton color="primary" variant="solid" @click="retryBoot()">{{ t('account.boot.retry') }}</UButton>
  </div>
  <!-- Post-wall sign-in: the splash finished back at 'wall', so 'hydrating' needs a
       real loading surface — a blank stage here reads as a crashed app for however
       long the account's cloud data takes to download. -->
  <div
    v-else-if="bootState === 'hydrating'"
    class="fixed inset-0 flex flex-col items-center justify-center gap-3"
  >
    <UIcon name="i-lucide-loader-circle" class="size-7 animate-spin text-muted" />
    <p class="text-sm text-muted">{{ t('account.boot.hydrating') }}</p>
  </div>
  <div v-else class="fixed inset-0" />
</template>
