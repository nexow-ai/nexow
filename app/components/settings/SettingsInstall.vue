<script setup lang="ts">
// PWA install — the headline card of Settings → This device. Uses @vite-pwa/nuxt's
// $pwa injection (see nuxt.config pwa.client.installPrompt) for the one-tap path.
//
// The card is ALWAYS on screen while the app isn't installed, because installing is
// the gate that also unlocks push and badging on iOS — and the browsers where that
// matters most are exactly the ones with no install prompt to offer. beforeinstallprompt
// is Chromium-only, so iOS Safari and Firefox used to get no install affordance at all
// while the Notifications section right below told them to install first. Where there
// is no prompt to hand, the card explains the manual route instead of hiding: the
// invariant being kept is "no Install button that does nothing when tapped", not
// "no install section".
const { t } = useI18n({ useScope: 'global' })
const { $pwa } = useNuxtApp()
const { ios, standalone } = useNativeCapabilities()

const canInstall = computed(() => !!$pwa?.showInstallPrompt)
// standalone is the only signal iOS gives us — it fires neither beforeinstallprompt
// nor appinstalled, so $pwa alone would keep offering to install an installed app.
const isInstalled = computed(() => !!$pwa?.isPWAInstalled || standalone.value)
const manualSteps = computed(() => {
  if (isInstalled.value || canInstall.value) return ''
  return ios.value ? t('native.install.stepsIos') : t('native.install.stepsMenu')
})

async function install() {
  await $pwa?.install()
}

// Fires once per CONFIRMED install (the browser's own 'appinstalled' event, which
// is what flips isPWAInstalled) — not on every click, and not on page loads where
// the app was already installed before this watcher existed.
if ($pwa) {
  watch(
    () => $pwa.isPWAInstalled,
    (installed, was) => {
      if (!installed || was) return
      $fetch<unknown>('/api/pwa/install', {
        method: 'POST',
        body: { platform: navigator.platform || null, userAgent: navigator.userAgent }
      }).catch(() => {})
    }
  )
}
</script>

<template>
  <!-- A column card (icon + title, copy, action pinned to the bottom) so it lines up
       with the native-app card beside it at equal height in Settings → Device. -->
  <section class="install flex h-full flex-col gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4">
    <div class="flex items-center gap-3">
      <div class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
        <UIcon :name="isInstalled ? 'i-lucide-check' : 'i-lucide-download'" class="size-5" />
      </div>
      <p class="min-w-0 text-sm font-semibold text-highlighted">{{ t('native.install.title') }}</p>
    </div>
    <p class="text-sm leading-snug text-muted">
      {{ isInstalled ? t('native.install.installed') : t('native.install.hint') }}
    </p>
    <p v-if="manualSteps" class="flex items-start gap-1.5 text-xs leading-relaxed text-muted">
      <UIcon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0" />
      <span>{{ manualSteps }}</span>
    </p>
    <UButton
      v-if="canInstall"
      :label="t('native.install.button')"
      icon="i-lucide-download"
      size="md"
      color="primary"
      class="mt-auto self-start"
      @click="install"
    />
  </section>
</template>
