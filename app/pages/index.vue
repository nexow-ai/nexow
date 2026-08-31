<script setup lang="ts">
// The dashboard is auth-walled and cloud-hydrated: the boot state (driven by the
// supabase-auth plugin) decides what this route shows. While 'pending'/'hydrating'
// the boot splash covers the page; 'wall' and 'error' render their own surfaces.
const { t } = useI18n({ useScope: 'global' })
const { bootState, bootError, retryBoot } = useAppBoot()
const { resumePendingShare } = useShareTarget()

// A share can get stranded here: email-confirmation links always land on '/',
// so a signed-out share sheet → sign up → confirm round trip loses the /share
// route (the payload itself survives in sessionStorage). Hand it back once the
// session is up — waiting for 'ready' keeps this clear of the PKCE code
// exchange that runs on this very route.
watch(bootState, (state) => {
  if (state === 'ready') void resumePendingShare()
}, { immediate: true })

useHead({
  title: 'x by nexow'
})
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
  <!-- pending / hydrating: the boot splash covers the stage (restored after wall sign-in). -->
  <div v-else class="fixed inset-0" />
</template>
