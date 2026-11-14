<script setup lang="ts">
// The native-app card, right under the PWA install card in Settings → This device.
// A phone is offered the mobile app in its own store (App Store / Google Play); a
// computer is offered the desktop app for its OS. Inside either native app (the mobile
// WebView exposes flutter_inappwebview, the desktop window window.__NEXOW_DESKTOP__)
// nothing is offered: that IS the app.
//
// Which offer, and its link, is the pure nativeAppOffer() (app/native/nativeApps.ts);
// the links are deploy config (runtimeConfig.public, NUXT_PUBLIC_*). Same invariant as
// SettingsInstall: never a button that goes nowhere. A missing link shows the card with
// a "not available yet" line instead of a button.
import { nativeAppOffer, type NativeAppOffer } from '~/native/nativeApps'

const { t } = useI18n({ useScope: 'global' })
const links = useRuntimeConfig().public

// Detected on mount: it reads the navigator, and the app renders client-side anyway.
const offer = ref<NativeAppOffer | null>(null)
onMounted(() => {
  offer.value = nativeAppOffer(
    {
      userAgent: navigator.userAgent,
      platform: navigator.platform || '',
      maxTouchPoints: navigator.maxTouchPoints || 0,
      inMobileApp: !!(window as unknown as { flutter_inappwebview?: unknown }).flutter_inappwebview,
      inDesktopApp: !!(window as unknown as { __NEXOW_DESKTOP__?: unknown }).__NEXOW_DESKTOP__
    },
    {
      appStoreUrl: links.appStoreUrl,
      playStoreUrl: links.playStoreUrl,
      desktopDownloadUrl: links.desktopDownloadUrl,
      desktopDownloadUrlMac: links.desktopDownloadUrlMac,
      desktopDownloadUrlWindows: links.desktopDownloadUrlWindows,
      desktopDownloadUrlLinux: links.desktopDownloadUrlLinux
    }
  )
})

const osName = (os: 'mac' | 'windows' | 'linux') => t(`native.apps.os.${os}`)

const view = computed(() => {
  const o = offer.value
  if (!o) return null
  if (o.kind === 'mobile') {
    const apple = o.store === 'appStore'
    return {
      icon: 'i-lucide-smartphone',
      title: t('native.apps.mobileTitle'),
      hint: t('native.apps.mobileHint'),
      url: o.url,
      button: apple ? t('native.apps.appStore') : t('native.apps.playStore'),
      buttonIcon: apple ? 'i-simple-icons-apple' : 'i-simple-icons-googleplay',
      unavailable: apple ? t('native.apps.mobileSoonAppStore') : t('native.apps.mobileSoonPlayStore')
    }
  }
  const osIcon = { mac: 'i-simple-icons-apple', windows: 'i-simple-icons-windows', linux: 'i-simple-icons-linux' }
  return {
    icon: 'i-lucide-monitor-down',
    title: t('native.apps.desktopTitle'),
    hint: t('native.apps.desktopHint'),
    url: o.url,
    button: o.os ? t('native.apps.download', { os: osName(o.os) }) : t('native.apps.downloadGeneric'),
    buttonIcon: o.os ? osIcon[o.os] : 'i-lucide-download',
    unavailable: o.os ? t('native.apps.desktopSoon', { os: osName(o.os) }) : ''
  }
})
</script>

<template>
  <!-- Quieter than the PWA card above it (neutral, not primary): installing the PWA
       stays the headline, this is the alternative. items-start keeps the icon with
       the title when the copy wraps in a narrow panel. -->
  <section
    v-if="view"
    class="native-app mb-3 flex items-start gap-3 rounded-xl border border-default bg-elevated/50 p-3"
  >
    <div class="flex size-10 shrink-0 items-center justify-center rounded-full bg-elevated text-highlighted">
      <UIcon :name="view.icon" class="size-5" />
    </div>
    <div class="min-w-0 flex-1">
      <p class="text-sm font-semibold text-highlighted">{{ view.title }}</p>
      <p class="mt-0.5 text-xs leading-relaxed text-dimmed">{{ view.hint }}</p>
      <!-- Under the copy, not beside it: store labels are long for a narrow panel. -->
      <UButton
        v-if="view.url"
        :to="view.url"
        target="_blank"
        external
        :label="view.button"
        :icon="view.buttonIcon"
        size="sm"
        color="neutral"
        variant="solid"
        class="mt-2"
      />
      <p v-else-if="view.unavailable" class="mt-1.5 flex items-start gap-1 text-xs leading-relaxed text-muted">
        <UIcon name="i-lucide-clock" class="mt-0.5 size-3.5 shrink-0" />
        <span>{{ view.unavailable }}</span>
      </p>
    </div>
  </section>
</template>
