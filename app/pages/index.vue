<script setup lang="ts">
// The dashboard is auth-walled and cloud-hydrated: the boot state (driven by the
// supabase-auth plugin) decides what this route shows. While 'pending'/'hydrating'
// the boot splash covers the page; 'wall' and 'error' render their own surfaces.
const { bootState } = useAppBoot()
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
  <AccountBootError v-else-if="bootState === 'error'" />
  <!-- pending / hydrating: the boot splash covers the stage (restored after wall sign-in). -->
  <div v-else class="fixed inset-0" />
</template>
