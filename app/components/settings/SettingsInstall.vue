<script setup lang="ts">
// PWA install — Settings → This device. Uses @vite-pwa/nuxt's $pwa injection
// (see nuxt.config pwa.client.installPrompt). Hidden when PWA is unavailable
// (e.g. dev without devOptions) or the browser hasn't fired beforeinstallprompt.
//
// One section, styled as the headline action of the tab rather than a subtle row —
// this is the single gate that also unlocks push and badging on iOS, so it earns
// the emphasis.
const { t } = useI18n({ useScope: 'global' })
const { $pwa } = useNuxtApp()

const canInstall = computed(() => !!$pwa?.showInstallPrompt)
const isInstalled = computed(() => !!$pwa?.isPWAInstalled)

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
      $fetch('/api/pwa/install', {
        method: 'POST',
        body: { platform: navigator.platform || null, userAgent: navigator.userAgent }
      }).catch(() => {})
    }
  )
}
</script>

<template>
  <section v-if="$pwa && (canInstall || isInstalled)" class="install mb-3 flex items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 p-3">
    <div class="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
      <UIcon :name="isInstalled ? 'i-lucide-check' : 'i-lucide-download'" class="size-5" />
    </div>
    <div class="min-w-0 flex-1">
      <p class="text-sm font-semibold text-highlighted">{{ t('native.install.title') }}</p>
      <p class="mt-0.5 text-xs leading-relaxed text-dimmed">
        {{ isInstalled ? t('native.install.installed') : t('native.install.hint') }}
      </p>
    </div>
    <UButton
      v-if="canInstall"
      :label="t('native.install.button')"
      icon="i-lucide-download"
      size="md"
      color="primary"
      class="shrink-0"
      @click="install"
    />
  </section>
</template>
