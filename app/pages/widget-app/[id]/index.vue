<script setup lang="ts">
import type { WidgetEmbedPayload } from '~~/server/utils/widgetEmbed'
import { widgetAppIconPath, widgetAppPath } from '~/widgets/pwa/contract'
import { registerWidgetApp } from '~/widgets/pwa/register'

definePageMeta({ layout: false })
const route = useRoute()
const client = useSupabaseClient()
const session = useSupabaseSession()
const user = useSupabaseUser()
const { locale } = useI18n()
const { openAuth } = useAuthModal()
const id = computed(() => String(route.params.id ?? ''))
const path = computed(() => widgetAppPath(id.value))
const widget = shallowRef<WidgetEmbedPayload | null>(null)
const loading = ref(true)
const status = ref(0)
const online = ref(true)
const standalone = ref(false)
const running = ref(false)
const ios = ref(false)
// iOS browsers other than Safari: Chrome (CriOS), Edge (EdgiOS) and Firefox (FxiOS)
// all add to the Home Screen since iOS 16.4, but through their own Share button.
const iosBrowser = ref<'safari' | 'chrome' | 'other'>('safari')
const installed = ref(false)
const installing = ref(false)
const installError = ref(false)
const workerReady = ref(false)
interface InstallPrompt extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}
const prompt = shallowRef<InstallPrompt | null>(null)
const token = computed(() => session.value?.access_token ?? null)
// The chosen icon, else the widget's last still (served by icon.get.ts), so the
// Home Screen shows what the app's grid shows instead of the Nexow logo.
const homeIcon = computed(() => widget.value?.icon?.url ?? widgetAppIconPath(id.value))
const t = computed(() => String(locale.value).startsWith('fr') ? {
  add: 'Ajouter à l’écran d’accueil', by: 'Une app par Nexow',
  detail: 'Ouvrez ce widget directement depuis votre écran d’accueil.',
  ios: 'Dans Safari, touchez Partager, puis « Sur l’écran d’accueil ». Gardez « Ouvrir comme app web » activé si proposé, puis touchez Ajouter.',
  iosChrome: 'Dans Chrome, touchez Partager (dans la barre d’adresse), puis « Sur l’écran d’accueil » et Ajouter. Nécessite iOS 16.4 ou plus récent.',
  iosOther: 'Dans le menu Partager du navigateur, choisissez « Sur l’écran d’accueil ». Si l’option manque, ouvrez ce lien dans Safari ou Chrome.',
  other: 'Dans le menu ⋮ de Chrome, choisissez « Installer l’application » ou « Ajouter à l’écran d’accueil ». Si cette option manque, ouvrez ce lien dans Chrome sur Android, ou dans Safari ou Chrome sur iPhone.',
  login: 'Se connecter', loginDetail: 'Connectez-vous au compte qui possède ce widget. La session de l’app mobile ne se transfère pas au navigateur.',
  unavailable: 'Widget indisponible', unavailableDetail: 'Ce widget a été supprimé, n’a pas de version exécutable ou n’est pas accessible avec ce compte.',
  failure: 'Impossible de charger ce widget', retry: 'Réessayer',
  offline: 'Vous êtes hors connexion', offlineDetail: 'Ce widget nécessite une connexion Internet.',
  install: 'Installer', preview: 'Ouvrir le widget', back: 'Installation',
  done: 'Installation demandée. Retrouvez le widget sur votre écran d’accueil.',
  installError: 'L’installation n’a pas abouti. Réessayez ou utilisez le menu du navigateur.',
  preparing: 'Préparation de l’installation…', change: 'Changer de compte',
} : {
  add: 'Add to Home Screen', by: 'An app by Nexow',
  detail: 'Open this widget directly from your Home Screen.',
  ios: 'In Safari, tap Share, then “Add to Home Screen”. Keep “Open as Web App” enabled if offered, then tap Add.',
  iosChrome: 'In Chrome, tap Share (in the address bar), then “Add to Home Screen” and Add. Requires iOS 16.4 or later.',
  iosOther: 'In your browser’s Share menu, choose “Add to Home Screen”. If it is missing, open this link in Safari or Chrome.',
  other: 'In Chrome’s ⋮ menu, choose “Install app” or “Add to Home screen”. If unavailable, open this link in Chrome on Android, or in Safari or Chrome on iPhone.',
  login: 'Sign in', loginDetail: 'Sign in to the account that owns this widget. Your mobile app session does not transfer to the browser.',
  unavailable: 'Widget unavailable', unavailableDetail: 'This widget was deleted, has no runnable version, or is not accessible with this account.',
  failure: 'Unable to load this widget', retry: 'Retry',
  offline: 'You’re offline', offlineDetail: 'This widget needs an internet connection.',
  install: 'Install', preview: 'Open widget', back: 'Installation',
  done: 'Installation requested. Look for the widget on your Home Screen.',
  installError: 'Installation did not complete. Try again or use the browser menu.',
  preparing: 'Preparing installation…', change: 'Use another account',
})

// No server-side payload or persistent cache contains the widget or session token.
let request = 0
let disposed = false
async function load() {
  const sequence = ++request
  widget.value = null
  status.value = 0
  loading.value = true
  try {
    const { data } = await client.auth.getSession()
    if (sequence !== request || disposed) return
    if (!data.session) { status.value = 401; return }
    const result = await $fetch<WidgetEmbedPayload>(`/api/widget-app/${encodeURIComponent(id.value)}`, { cache: 'no-store' })
    if (sequence === request && !disposed) widget.value = result
  } catch (error) {
    if (sequence === request && !disposed) status.value = Number((error as { statusCode?: number }).statusCode ?? 500)
  } finally {
    if (sequence === request && !disposed) loading.value = false
  }
}
async function install() {
  const event = prompt.value
  if (!event || installing.value) return
  prompt.value = null
  installing.value = true
  installError.value = false
  try {
    await event.prompt()
    installed.value = (await event.userChoice).outcome === 'accepted'
  } catch { installError.value = true }
  finally { installing.value = false }
}
const onPrompt = (event: Event) => { event.preventDefault(); prompt.value = event as InstallPrompt }
const onInstalled = () => { installed.value = true; prompt.value = null }
const onConnection = () => { online.value = navigator.onLine }
let display: MediaQueryList | undefined
const onDisplay = () => { standalone.value = !!display?.matches || !!(navigator as Navigator & { standalone?: boolean }).standalone }
let stopAuth: (() => void) | undefined
onMounted(async () => {
  online.value = navigator.onLine
  ios.value = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  iosBrowser.value = /CriOS\//.test(navigator.userAgent) ? 'chrome' : /FxiOS\/|EdgiOS\/|OPiOS\//.test(navigator.userAgent) ? 'other' : 'safari'
  display = window.matchMedia('(display-mode: standalone)')
  onDisplay()
  display.addEventListener('change', onDisplay)
  window.addEventListener('beforeinstallprompt', onPrompt)
  window.addEventListener('appinstalled', onInstalled)
  window.addEventListener('online', onConnection)
  window.addEventListener('offline', onConnection)
  // Auth changes invalidate the previous account's runtime immediately.
  stopAuth = watch(token, () => { void load() })
  void registerWidgetApp(id.value).then(() => { workerReady.value = true }).catch(() => { if (!ios.value) installError.value = true })  // iOS Home Screen apps install without it
  await load()
})
onBeforeUnmount(() => {
  disposed = true
  request++
  stopAuth?.()
  display?.removeEventListener('change', onDisplay)
  window.removeEventListener('beforeinstallprompt', onPrompt)
  window.removeEventListener('appinstalled', onInstalled)
  window.removeEventListener('online', onConnection)
  window.removeEventListener('offline', onConnection)
})
useHead(() => ({
  title: widget.value?.title ?? 'Widget · Nexow',
  meta: [
    { name: 'robots', content: 'noindex,nofollow' },
    { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
    { name: 'apple-mobile-web-app-capable', content: 'yes' },
    { name: 'apple-mobile-web-app-title', content: widget.value?.title ?? 'Widget' },
  ],
  link: widget.value ? [
    { rel: 'manifest', href: `${path.value}manifest.webmanifest`, crossorigin: 'use-credentials' as const },
    { key: 'nexow-touch-icon', rel: 'apple-touch-icon', sizes: '180x180', href: homeIcon.value },
  ] : [],
}))
</script>

<template>
  <main class="widget-app bg-default text-default">
    <div v-if="loading" role="status" class="flex min-h-dvh items-center justify-center">
      <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin" aria-label="Loading" />
    </div>
    <section v-else-if="!online || status || !widget" class="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6">
      <UIcon :name="!online ? 'i-lucide-wifi-off' : status === 401 ? 'i-lucide-lock-keyhole' : 'i-lucide-cloud-off'" class="size-8 text-muted" />
      <h1 class="text-xl font-semibold">{{ !online ? t.offline : status === 401 ? t.login : [403, 404].includes(status) ? t.unavailable : t.failure }}</h1>
      <p class="text-muted">{{ !online ? t.offlineDetail : status === 401 ? t.loginDetail : [403, 404].includes(status) ? t.unavailableDetail : t.failure }}</p>
      <UButton v-if="status === 401" block @click="openAuth()">{{ t.login }}</UButton>
      <UButton v-else block @click="load">{{ t.retry }}</UButton>
      <UButton v-if="[403, 404].includes(status)" variant="ghost" @click="openAuth()">{{ t.change }}</UButton>
    </section>
    <template v-else-if="(standalone && route.query.install !== '1') || running">
      <UButton v-if="!standalone" variant="ghost" class="m-2" @click="running = false">{{ t.back }}</UButton>
      <div class="runtime" :class="{ preview: !standalone }">
        <WidgetsRuntime :key="`${id}:${user?.sub}:${widget.versionId}`"
          :code="widget.code" :files="widget.files" :widget-id="widget.id" :title="widget.title"
          :initial-state="widget.state" :initial-store-items="widget.storeItems"
          :mobile-auth-token="token" :scores-game-key="widget.gameKey ?? null" fill-viewport stats="off" />
      </div>
    </template>
    <section v-else class="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 p-6">
      <img :src="homeIcon" alt="" class="size-20 rounded-2xl object-cover">
      <div>
        <p class="text-sm text-muted">{{ t.by }}</p>
        <h1 class="mt-1 text-2xl font-semibold break-words">{{ widget.title }}</h1>
      </div>
      <h2 class="text-lg font-medium">{{ t.add }}</h2>
      <p class="text-muted">{{ t.detail }}</p>
      <p class="rounded-xl border border-default bg-elevated p-4 leading-relaxed">{{ !ios ? t.other : iosBrowser === 'chrome' ? t.iosChrome : iosBrowser === 'other' ? t.iosOther : t.ios }}</p>
      <UButton v-if="prompt && workerReady" :loading="installing" block icon="i-lucide-download" @click="install">{{ t.install }}</UButton>
      <p v-if="installed" role="status" class="text-sm text-success">{{ t.done }}</p>
      <p v-if="installError" role="alert" class="text-sm text-error">{{ t.installError }}</p>
      <UButton variant="soft" block @click="running = true">{{ t.preview }}</UButton>
      <p class="text-xs text-muted">{{ t.offlineDetail }}</p>
    </section>
  </main>
</template>

<style scoped>
.widget-app { min-height: 100dvh; padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
.runtime { height: calc(100dvh - env(safe-area-inset-top) - env(safe-area-inset-bottom)); }
.runtime.preview { height: calc(100dvh - 60px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); }
</style>
