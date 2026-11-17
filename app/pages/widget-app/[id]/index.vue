<script setup lang="ts">
// One widget as its own app, on the apps host. In the installed window it's the widget and
// nothing else. In a browser it's the page that offers the install, with the widget running
// behind the card. The launch logic lives in useWidgetAppLaunch; this is the views and what the
// OS reads from the document head.
import { deviceKey } from '~/devices/deviceIdentity'
import { isIos, isStandalonePwa } from '~/native/capabilities'
import { pinBrowserThemeColor } from '~/composables/settings/useBrowserThemeColor'
import { COOKIE_CONSENT_EVENT, hasCookieConsent } from '~/utils/cookieConsent'
import { widgetAppIconPath } from '~/widgets/pwa/contract'
import { registerWidgetApp } from '~/widgets/pwa/register'
import { mainAppOrigin } from '~/widgets/pwa/origin'
import { WIDGET_PWA_DEFAULT_ACCENT, cleanAppName, shortAppName, widgetPwaIconsStale } from '~/widgets/pwa/identity'
import { WIDGET_ICON_GLYPH_NAMES } from '~/widgets/pwa/glyphs'
import { defaultWidgetIconChoice, renderWidgetIcons, uploadWidgetIcons, type IconStorage, type WidgetIconChoice } from '~/widgets/pwa/iconRender'
import { dismissWidgetAppSplash, readWidgetAppSplash } from '~/widgets/pwa/payloadCache'
import { installStrategy, readInstallContext } from '~/widgets/pwa/strategy'
import type { SiteOpenRequest } from '~/composables/widgets/useWidgetBridge'

definePageMeta({ layout: false })

const route = useRoute()
const client = useSupabaseClient()
const { t } = useI18n({ useScope: 'global' })
const id = computed(() => String(route.params.id ?? ''))

const launch = useWidgetAppLaunch(id)
const { view, widget, runKey, token, writeGate, fromCache, offline, peek, confirming } = launch
const persistenceSeed = computed(() => widget.value?.persistenceLoaded === true && launch.ownerId.value ? {
  ownerId: launch.ownerId.value,
  persistenceLoaded: true as const,
  stateRevision: widget.value.stateRevision ?? null,
  storeRevisions: widget.value.storeRevisions ?? {},
  readAt: widget.value.readAt
} : null)
const installPrompt = useWidgetAppInstallPrompt(id)
const { prompt, installing, installed, failed: installFailed, showMenuHint } = installPrompt

/** Using the widget full size from the install page, before deciding. */
const trying = ref(false)
const workerReady = ref(false)
const launchTicket = ref<string | null>(null)

const pwa = computed(() => widget.value?.pwa ?? null)
// Sign-in, "removed" and the other screens with no payload still know whose app this is, from
// what the launch splash saved. Read once: it's only ever the fallback.
const saved = readWidgetAppSplash(id.value)
const title = computed(() => pwa.value?.name ?? widget.value?.title ?? peek.value?.title ?? saved?.name ?? '')
const accent = computed(() => pwa.value?.accent ?? peek.value?.accent ?? saved?.accent ?? WIDGET_PWA_DEFAULT_ACCENT)
// The last fallback is the widget's last still (icon.get.ts), what the mobile grid shows. It needs
// the session cookie, so only once the widget has loaded.
const homeIcon = computed(() => widget.value ? widgetAppIconPath(widget.value.id) : null)
const icon = computed(() => pwa.value?.icons.any512 ?? widget.value?.icon?.url ?? peek.value?.iconUrl ?? (saved?.icon || null) ?? homeIcon.value)

const strategy = computed(() => installStrategy(readInstallContext(navigator.userAgent, {
  maxTouchPoints: navigator.maxTouchPoints,
  // The strategy is about where this page is, and it's in a real browser whenever it's offering
  // to install. An installed Nexow can't be what's showing it.
  standalone: false
})))

// The runtime never mounts without a token: see useWidgetAppLaunch.
const showRuntime = computed(() => !!widget.value && !!token.value && (view.value === 'run' || view.value === 'install'))
const showCard = computed(() => view.value !== 'run' && view.value !== 'starting' && !trying.value)
const runtimeBehind = computed(() => view.value === 'install' && !trying.value)

/** Answering the cookie question while the page is open has to reach the launch link too. */
const consented = ref(hasCookieConsent())
const onConsent = () => { consented.value = true }

/** What a launch link carries besides the ticket, for an app that starts with empty storage. */
const launchExtras = computed(() => {
  const device = deviceKey()
  return `${device ? `&d=${device}` : ''}${consented.value ? '&c=1' : ''}`
})

const manifestHref = computed(() => {
  const signed = widget.value?.manifestUrl
  if (!signed) return null
  // A new href is what makes the browser read the manifest again, so icons drawn while the page
  // is open reach the install prompt. The route ignores `v`.
  const base = pwa.value ? `${signed}&v=${pwa.value.updatedAt}` : signed
  return launchTicket.value ? `${base}&launch=${launchTicket.value}${launchExtras.value}` : base
})

/** iOS may read the page's own URL instead of start_url, so it has to say the same thing. */
function writeLaunchUrl(): void {
  if (!launchTicket.value) return
  const url = new URL(window.location.href)
  for (const [key, value] of new URLSearchParams(`launch=${launchTicket.value}${launchExtras.value}`)) url.searchParams.set(key, value)
  window.history.replaceState(window.history.state, '', url.toString())
}
watch(consented, writeLaunchUrl)

watch(accent, (next) => pinBrowserThemeColor(next), { immediate: true })

useHead(() => ({
  title: title.value || t('widget.install.defaultName'),
  meta: [
    { name: 'robots', content: 'noindex,nofollow' },
    { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
    { name: 'apple-mobile-web-app-capable', content: 'yes' },
    { name: 'mobile-web-app-capable', content: 'yes' },
    { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
    { name: 'apple-mobile-web-app-title', content: pwa.value?.shortName ?? shortAppName(cleanAppName(title.value)) ?? 'Widget' }
  ],
  link: [
    ...(manifestHref.value ? [{ rel: 'manifest', href: manifestHref.value }] : []),
    ...(pwa.value
      ? [
          { key: 'nexow-touch-icon', rel: 'apple-touch-icon', sizes: '180x180', href: pwa.value.icons.apple180 },
          { rel: 'icon', type: 'image/png', sizes: '192x192', href: pwa.value.icons.any192 }
        ]
      // iOS reads this at Add to Home Screen. Before icons are drawn, the phone's icon or the last
      // still beats a screenshot of the page.
      : homeIcon.value
        ? [{ key: 'nexow-touch-icon', rel: 'apple-touch-icon', sizes: '180x180', href: widget.value?.icon?.url ?? homeIcon.value }]
        : [])
  ]
}))

// The app's service worker registers as soon as a page for it exists, because that is what makes
// the next launch instant, whether or not this one ever installs.
onMounted(() => {
  window.addEventListener(COOKIE_CONSENT_EVENT, onConsent)
  void registerWidgetApp(id.value).then(() => { workerReady.value = true }).catch(() => undefined)
})

/**
 * A widget reached without going through the sheet (the mobile app's install link, or an icon
 * changed on the phone since) gets its icons here, before anything is offered: an install of the
 * Nexow logo can't be taken back without uninstalling.
 */
let preparingFor: string | null = null
/** While icons are drawn, the prompt waits: Chrome would otherwise offer the fallback icon. */
const drawingIcons = ref(false)
async function ensureIdentity(): Promise<void> {
  const current = widget.value
  if (!current || view.value !== 'install' || !navigator.onLine) return
  if (!widgetPwaIconsStale(current.pwa ?? null, current.icon?.url) || preparingFor === current.id) return
  preparingFor = current.id
  drawingIcons.value = true
  let still: string | null = null
  try {
    const { data } = await client.auth.getSession()
    const userId = data.session?.user.id
    if (!userId) return
    // The phone's icon, else the last still (so the Home Screen shows what the mobile grid
    // shows), else a symbol on a colour.
    still = current.icon?.url ? null : await lastStillUrl(current.id)
    const choice: WidgetIconChoice = current.icon?.url
      ? { kind: 'image', url: current.icon.url }
      : still
        ? { kind: 'image', url: still }
        : defaultWidgetIconChoice(current.id, WIDGET_ICON_GLYPH_NAMES)
    const rendered = await renderWidgetIcons(choice)
    const uploaded = await uploadWidgetIcons(client.storage as unknown as IconStorage, userId, current.id, rendered)
    const now = Date.now()
    const name = cleanAppName(current.pwa?.name ?? current.title) || 'Widget'
    const { pwa: saved } = await $fetch<{ pwa: NonNullable<typeof current.pwa> }>(`/api/widget-app/${encodeURIComponent(current.id)}/identity`, {
      method: 'POST',
      body: {
        pwa: {
          name,
          shortName: shortAppName(name),
          accent: current.pwa?.accent ?? rendered.accent,
          icons: uploaded.icons,
          source: current.icon?.url ?? uploaded.square512,
          installedAt: current.pwa?.installedAt || now,
          updatedAt: now
        }
      }
    })
    if (widget.value?.id === current.id) widget.value = { ...widget.value, pwa: saved }
  } catch {
    // The manifest still answers with the fallback icons, so install keeps working.
  } finally {
    if (still) URL.revokeObjectURL(still)
    drawingIcons.value = false
  }
}

/** The widget's last still as a local URL, or null when it has none (icon.get.ts redirects then). */
async function lastStillUrl(widgetId: string): Promise<string | null> {
  try {
    const response = await fetch(widgetAppIconPath(widgetId), { credentials: 'same-origin', cache: 'no-store' })
    if (!response.ok || response.redirected) return null
    const blob = await response.blob()
    return blob.type.startsWith('image/') ? URL.createObjectURL(blob) : null
  } catch {
    return null
  }
}

/**
 * An iOS Home Screen app doesn't share Safari's session, so it needs a way to sign itself in on
 * first launch. iOS reads the manifest's start_url, or falls back to the page's own URL, at
 * the moment of Add to Home Screen, so the ticket goes in both, and is re-minted before it dies.
 */
let launchRefresh: ReturnType<typeof setInterval> | undefined
async function mintLaunchTicket(): Promise<void> {
  try {
    const { ticket } = await $fetch<{ ticket: string }>('/api/widget-app/tickets', {
      method: 'POST',
      body: { widgetId: id.value, kind: 'launch' }
    })
    launchTicket.value = ticket
    writeLaunchUrl()
  } catch {
    // Without it the installed app opens on its sign-in screen, which still works.
  }
}

watch([view, widget], ([nextView, nextWidget]) => {
  if (nextView !== 'install' || !nextWidget) return
  void ensureIdentity()
  if (isIos() && !isStandalonePwa() && !launchRefresh) {
    void mintLaunchTicket()
    launchRefresh = setInterval(() => void mintLaunchTicket(), 25 * 60_000)
  }
}, { immediate: true })

onBeforeUnmount(() => {
  clearTimeout(splashCap)
  clearInterval(launchRefresh)
  window.removeEventListener(COOKIE_CONSENT_EVENT, onConsent)
})

// A launch goes from the icon on its colour straight to the widget, the way a native app does.
// Showing the runtime's cover in between meant a white flash and a spinner on every launch. The
// cap is so a widget that never paints still ends up on screen, with whatever error it has.
const SPLASH_CAP_MS = 8000
let splashCap: ReturnType<typeof setTimeout> | undefined
watch(view, (next) => {
  if (next === 'run') splashCap = setTimeout(dismissWidgetAppSplash, SPLASH_CAP_MS)
})
function onRevealed(): void {
  clearTimeout(splashCap)
  dismissWidgetAppSplash()
}

function onOpenSite(request: SiteOpenRequest): void {
  try {
    const url = new URL(request.href, window.location.href)
    if (url.protocol === 'https:' || url.protocol === 'http:') window.open(url.href, '_blank', 'noopener')
  } catch {
    /* not a link */
  }
}

function openNexow(): void {
  window.location.href = mainAppOrigin(window.location.origin)
}
</script>

<template>
  <main class="widget-app" :style="{ '--widget-app-accent': accent }">
    <div v-if="showRuntime && widget" class="widget-app__runtime" :class="{ 'widget-app__runtime--behind': runtimeBehind, 'widget-app__runtime--with-home': !runtimeBehind && !trying }" :inert="runtimeBehind || undefined">
      <WidgetsRuntime
        :key="`${widget.id}:${runKey}`"
        :code="widget.code"
        :files="widget.files"
        :widget-id="widget.id"
        :title="widget.title"
        :lineage-id="widget.lineageId ?? null"
        lineage-owned
        :initial-state="widget.state"
        :initial-store-items="widget.storeItems"
        :mobile-persistence-seed="persistenceSeed"
        :mobile-auth-token="token"
        :write-gate="writeGate"
        :scores-game-key="widget.gameKey ?? null"
        fill-viewport
        stats="off"
        @open-site="onOpenSite"
        @revealed="onRevealed"
      />
    </div>

    <UButton
      v-if="showRuntime && !runtimeBehind && !trying"
      :label="t('widget.install.state.openNexow')"
      icon="i-lucide-house"
      color="neutral"
      variant="solid"
      size="sm"
      class="widget-app__home"
      @click="openNexow"
    />

    <div v-if="(offline || fromCache) && showRuntime" class="widget-app__pill" role="status">
      <UIcon name="i-lucide-wifi-off" class="size-3.5" />
      {{ t(offline ? 'widget.install.offlinePill' : 'widget.install.cachedPill') }}
    </div>

    <UButton
      v-if="trying"
      :label="t('widget.install.backToInstall')"
      icon="i-lucide-arrow-left"
      color="neutral"
      variant="solid"
      size="sm"
      class="widget-app__back"
      @click="trying = false"
    />

    <div v-if="showCard" class="widget-app__stage">
      <WidgetsInstallCard
        :view="view"
        :title="title"
        :icon="icon"
        :accent="accent"
        :strategy="strategy"
        :peek="peek"
        :confirming="confirming"
        :can-prompt="!!prompt && !drawingIcons"
        :installing="installing"
        :installed="installed"
        :install-failed="installFailed"
        :show-menu-hint="showMenuHint"
        :ready="workerReady && !!manifestHref"
        @install="installPrompt.install()"
        @try="trying = true"
        @accept="launch.acceptLink()"
        @decline="launch.declineLink()"
        @sign-in="launch.openSignIn()"
        @step-up="launch.openStepUp()"
        @retry="launch.retry()"
        @open-nexow="openNexow"
      />
    </div>
  </main>
</template>

<style scoped>
.widget-app {
  position: fixed;
  inset: 0;
  overflow: hidden;
  background: var(--widget-app-accent);
}
.widget-app__runtime {
  position: absolute;
  inset: 0;
  background: var(--ui-bg);
  padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
  transition: transform .35s ease, filter .35s ease, border-radius .35s ease;
}
.widget-app__runtime--with-home {
  padding-top: calc(env(safe-area-inset-top) + 56px);
}
.widget-app__runtime--behind {
  transform: scale(.94);
  filter: saturate(.85) brightness(.75);
  border-radius: 28px;
  overflow: hidden;
  pointer-events: none;
}
.widget-app__stage {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  overflow-y: auto;
  background: radial-gradient(circle at 50% 30%, color-mix(in oklab, var(--widget-app-accent) 45%, transparent), color-mix(in oklab, #000 45%, transparent));
}
.widget-app__home {
  position: absolute;
  z-index: 20;
  right: max(12px, env(safe-area-inset-right));
  top: calc(env(safe-area-inset-top) + 6px);
  min-height: 44px;
}
.widget-app__pill {
  position: absolute;
  top: calc(env(safe-area-inset-top) + 8px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  color: #fff;
  background: rgba(0, 0, 0, .72);
}
.widget-app__back {
  position: absolute;
  top: calc(env(safe-area-inset-top) + 8px);
  left: calc(env(safe-area-inset-left) + 8px);
  z-index: 20;
}
</style>
