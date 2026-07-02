<script setup lang="ts">
// PWA install prompt for the General tab. Uses @vite-pwa/nuxt's $pwa injection
// (see nuxt.config pwa.client.installPrompt). Hidden when PWA is unavailable
// (e.g. dev without devOptions) or the browser hasn't fired beforeinstallprompt.
const { $pwa } = useNuxtApp()

const canInstall = computed(() => !!$pwa?.showInstallPrompt)
const isInstalled = computed(() => !!$pwa?.isPWAInstalled)

async function install() {
  await $pwa?.install()
}
</script>

<template>
  <section v-if="$pwa && (canInstall || isInstalled)" class="mb-3">
    <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ $t('settings.general.install.title') }}</div>
    <div class="flex flex-col gap-2 px-1">
      <p class="text-xs text-dimmed">{{ $t('settings.general.install.hint') }}</p>
      <UButton
        v-if="canInstall"
        :label="$t('settings.general.install.button')"
        icon="i-lucide-download"
        size="xs"
        color="primary"
        variant="subtle"
        class="w-fit"
        @click="install"
      />
      <p v-else class="flex items-center gap-1 text-xs text-muted">
        <UIcon name="i-lucide-check" class="size-3.5" /> {{ $t('settings.general.install.installed') }}
      </p>
    </div>
  </section>
</template>
