<script setup lang="ts">
// "Install as app": the one place a widget gets its name, icon and colour, and leaves for the
// device. What happens after the button depends entirely on the browser (~/widgets/pwa/strategy),
// so this screen only knows the stages: editing, working, waiting on the other window, done.
import { isStandalonePwa, isIos } from '~/native/capabilities'
import { getWidgetRecord, type WidgetRecord } from '~/widgets/db'
import { widgetAppOrigin } from '~/widgets/pwa/origin'
import { previewWidgetIcon, type IconStorage, type WidgetIconChoice } from '~/widgets/pwa/iconRender'
import { widgetPwaIconsStale } from '~/widgets/pwa/identity'
import { androidChromeIntent, installStrategy, readInstallContext } from '~/widgets/pwa/strategy'
import {
  WIDGET_APP_INSTALLED_MESSAGE,
  initialIconChoice,
  mintWidgetAppLink,
  prepareWidgetApp,
  widgetInstallBlock,
  type WidgetInstallBlock
} from '~/composables/widgets/useWidgetInstall'

const { t } = useI18n({ useScope: 'global' })
const { target, close } = useWidgetInstall()
const client = useSupabaseClient()
const user = useSupabaseUser()
const { copyThumbnailTo, thumbnailFor, ensureThumbnailsLoaded } = useWidgetThumbnails()
const appLock = useAppLock()

type Stage = 'edit' | 'working' | 'waiting' | 'installed' | 'qr' | 'link' | 'failed'

const open = computed({
  get: () => !!target.value,
  set: (value: boolean) => { if (!value) close() }
})
const stage = ref<Stage>('edit')
const loading = ref(true)
const block = ref<WidgetInstallBlock>(null)
const record = shallowRef<WidgetRecord | null>(null)
const name = ref('')
const choice = ref<WidgetIconChoice>({ kind: 'glyph', glyph: 'sparkles', background: '#0D9488' })
/** Set when the user picked a colour themselves. Otherwise it follows the icon. */
const accentOverride = ref<string | null>(null)
const derivedAccent = ref('#18181B')
const previewIcon = ref<string | null>(null)
const touched = ref(false)
const previewFor = ref<'phone' | 'desktop'>('desktop')
const snapshot = ref<string | null>(null)
const installUrl = ref<string | null>(null)
const qrUrl = ref<string | null>(null)
const qrExpiresAt = ref<number>(0)
const now = ref(Date.now())
const preparedId = ref<string | null>(null)
const copied = ref(false)
const failure = ref('')

const context = computed(() => readInstallContext(navigator.userAgent, {
  maxTouchPoints: navigator.maxTouchPoints,
  standalone: isStandalonePwa()
}))
const strategy = computed(() => installStrategy(context.value))
const accent = computed(() => accentOverride.value ?? derivedAccent.value)

/** The main button says what it's about to do on this device. */
const primaryLabel = computed(() => {
  switch (strategy.value.kind) {
    case 'prompt': return t('widget.install.install')
    case 'android-intent': return t('widget.install.continueInChrome')
    case 'open-in-browser': return t('widget.install.getLink')
    case 'use-another-browser': return t('widget.install.getLink')
    default: return t('widget.install.continue')
  }
})
/** Strategies that hand over to a real browser window we can open from this click. */
const opensWindow = computed(() => ['prompt', 'ios-steps', 'mac-safari-steps', 'firefox-android-steps'].includes(strategy.value.kind))

watch(target, async (next) => {
  stage.value = 'edit'
  installUrl.value = null
  qrUrl.value = null
  preparedId.value = null
  accentOverride.value = null
  touched.value = false
  failure.value = ''
  if (!next) return
  loading.value = true
  name.value = next.title
  previewFor.value = context.value.os === 'ios' || context.value.os === 'android' ? 'phone' : 'desktop'
  const live = next.widgetId ? await getWidgetRecord(next.widgetId).catch(() => null) : null
  if (target.value !== next) return
  record.value = live ?? null
  block.value = widgetInstallBlock(live, next.entry)
  const seed = next.widgetId ?? next.entry?.id ?? next.title
  const icon = live?.icon ?? next.entry?.icon
  choice.value = initialIconChoice(seed, icon)
  if (live?.pwa) {
    name.value = live.pwa.name
    accentOverride.value = live.pwa.accent
  }
  await Promise.resolve(ensureThumbnailsLoaded()).catch(() => undefined)
  if (target.value !== next) return
  snapshot.value = thumbnailFor(next.widgetId ?? next.entry?.id ?? '') ?? null
  loading.value = false
}, { immediate: true })

// Drawn by the same code as the upload, so the preview can't disagree with the home screen.
let previewRun = 0
watch(choice, async (next) => {
  const run = ++previewRun
  try {
    const { icon, accent: derived } = await previewWidgetIcon(next)
    if (run !== previewRun) return
    previewIcon.value = icon
    derivedAccent.value = derived
  } catch {
    if (run === previewRun) previewIcon.value = null
  }
}, { immediate: true, deep: true })

function onChoice(next: WidgetIconChoice): void {
  choice.value = next
  touched.value = true
}

async function prepare(): Promise<string> {
  const current = target.value
  const userId = (user.value as { sub?: string } | null)?.sub
  if (!current || !userId) throw new Error('Not ready')
  // The widget's picture changed on the phone since the icons were drawn.
  const stale = widgetPwaIconsStale(record.value?.pwa ?? null, record.value?.icon?.url)
  const id = await prepareWidgetApp({
    target: preparedId.value ? { ...current, widgetId: preparedId.value } : current,
    name: name.value,
    choice: choice.value,
    redraw: touched.value || stale,
    accent: accentOverride.value,
    userId,
    storage: client.storage as unknown as IconStorage,
    thumbnailFrom: copyThumbnailTo
  })
  // Pressing the button again, or moving on to the QR code, reuses this rather than redrawing.
  preparedId.value = id
  record.value = await getWidgetRecord(id).catch(() => record.value) ?? record.value
  touched.value = false
  return id
}

function fail(error: unknown): void {
  const status = Number((error as { statusCode?: number })?.statusCode ?? 0)
  failure.value = status === 403 ? t('widget.install.errorStepUp') : t('widget.install.errorGeneric')
  stage.value = 'failed'
}

async function install(): Promise<void> {
  // Opened now, while this click still counts as a gesture. Browsers block a window opened
  // after an await, and everything below awaits.
  let opened: Window | null = null
  if (opensWindow.value) {
    const popup = strategy.value.kind === 'prompt' && strategy.value.surface === 'popup'
    opened = popup
      ? window.open('about:blank', 'nexow-widget-install', 'popup,width=480,height=760')
      : window.open('about:blank', '_blank')
  }
  stage.value = 'working'
  try {
    const id = await prepare()
    // Leaving for a different browser can land anywhere, so that link asks before signing in.
    const crossBrowser = strategy.value.kind === 'open-in-browser' || strategy.value.kind === 'use-another-browser'
    const { url } = await mintWidgetAppLink(id, crossBrowser ? 'other-device' : 'same-device')
    installUrl.value = strategy.value.kind === 'android-intent' ? androidChromeIntent(url) : url
    if (opened) {
      opened.location.href = url
      stage.value = 'waiting'
    } else {
      // No window: blocked as a popup, or a strategy that needs its own tap on a real link.
      stage.value = 'link'
    }
  } catch (error) {
    opened?.close()
    fail(error)
  }
}

async function showQr(): Promise<void> {
  stage.value = 'working'
  try {
    const id = await prepare()
    const { url, expiresAt } = await mintWidgetAppLink(id, 'other-device')
    qrUrl.value = url
    qrExpiresAt.value = Date.parse(expiresAt)
    now.value = Date.now()
    stage.value = 'qr'
  } catch (error) {
    fail(error)
  }
}

const qrSecondsLeft = computed(() => Math.max(0, Math.ceil((qrExpiresAt.value - now.value) / 1000)))
const qrCountdown = computed(() => {
  const left = qrSecondsLeft.value
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
})

async function copyLink(url: string | null): Promise<void> {
  if (!url) return
  await navigator.clipboard?.writeText(url).catch(() => undefined)
  copied.value = true
  window.setTimeout(() => { copied.value = false }, 1800)
}

function onMessage(event: MessageEvent): void {
  if (event.origin !== widgetAppOrigin(window.location.origin)) return
  const data = event.data as { type?: unknown; widgetId?: unknown } | null
  if (data?.type === WIDGET_APP_INSTALLED_MESSAGE && data.widgetId === preparedId.value) stage.value = 'installed'
}

let ticker: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  window.addEventListener('message', onMessage)
  ticker = setInterval(() => { now.value = Date.now() }, 1000)
})
onBeforeUnmount(() => {
  window.removeEventListener('message', onMessage)
  clearInterval(ticker)
})

const iosNote = computed(() => isIos())
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="t('widget.install.title')"
    :description="t('widget.install.description')"
    :ui="{ content: 'sm:max-w-3xl' }"
  >
    <template #body>
      <div v-if="loading" class="flex h-72 items-center justify-center" role="status">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-muted" :aria-label="t('common.loading')" />
      </div>

      <div v-else-if="block" class="flex flex-col items-center gap-3 px-4 py-10 text-center">
        <UIcon :name="block === 'privacy' ? 'i-lucide-hard-drive' : 'i-lucide-hammer'" class="size-8 text-muted" />
        <p class="text-base font-medium text-highlighted">{{ t(`widget.install.blocked.${block}Title`) }}</p>
        <p class="max-w-md text-sm text-muted">{{ t(`widget.install.blocked.${block}Body`) }}</p>
      </div>

      <div v-else class="grid gap-6 md:grid-cols-[auto_minmax(0,1fr)]">
        <div class="flex flex-col items-center gap-3">
          <WidgetsInstallPreview :icon="previewIcon" :name="name" :device="previewFor" />
          <USwitch
            :model-value="previewFor === 'phone'"
            size="xs"
            :label="t('widget.install.previewPhone')"
            @update:model-value="(on: boolean) => { previewFor = on ? 'phone' : 'desktop' }"
          />
        </div>

        <!-- Editing -->
        <div v-if="stage === 'edit'" class="flex min-w-0 flex-col gap-4">
          <UFormField :label="t('widget.install.name')" :hint="t('widget.install.nameHint')">
            <UInput v-model="name" :maxlength="45" class="w-full" />
          </UFormField>
          <UFormField :label="t('widget.install.icon')">
            <WidgetsInstallIconStudio :model-value="choice" :snapshot="snapshot" @update:model-value="onChoice" />
          </UFormField>
          <UFormField :label="t('widget.install.accent')" :hint="t('widget.install.accentHint')">
            <div class="flex items-center gap-2">
              <input
                :value="accent"
                type="color"
                class="size-7 cursor-pointer rounded-md border border-default bg-transparent"
                :aria-label="t('widget.install.accent')"
                @input="accentOverride = ($event.target as HTMLInputElement).value.toUpperCase()"
              >
              <UButton
                v-if="accentOverride"
                :label="t('widget.install.accentReset')"
                color="neutral"
                variant="ghost"
                size="xs"
                @click="accentOverride = null"
              />
            </div>
          </UFormField>

          <p v-if="appLock.enabled.value" class="flex items-start gap-2 rounded-lg bg-warning/10 p-2.5 text-xs text-toned">
            <UIcon name="i-lucide-lock-open" class="mt-0.5 size-3.5 shrink-0 text-warning" />
            {{ t('widget.install.appLockNote') }}
          </p>
          <p v-if="record?.pwa && iosNote" class="text-xs text-muted">{{ t('widget.install.iosUpdateNote') }}</p>

          <div class="mt-auto flex flex-wrap items-center gap-2">
            <UButton :label="primaryLabel" icon="i-lucide-download" :disabled="!name.trim()" @click="install" />
            <UButton :label="t('widget.install.anotherDevice')" icon="i-lucide-qr-code" color="neutral" variant="soft" :disabled="!name.trim()" @click="showQr" />
          </div>
        </div>

        <!-- Working -->
        <div v-else-if="stage === 'working'" class="flex flex-col items-center justify-center gap-3 py-10 text-center" role="status">
          <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-primary" />
          <p class="text-sm text-toned">{{ t('widget.install.working') }}</p>
        </div>

        <!-- Finishing in the other window -->
        <div v-else-if="stage === 'waiting'" class="flex flex-col justify-center gap-3">
          <p class="text-base font-medium text-highlighted">{{ t('widget.install.waitingTitle') }}</p>
          <p class="text-sm text-muted">{{ t('widget.install.waitingBody') }}</p>
          <div class="flex flex-wrap gap-2">
            <UButton :label="t('widget.install.reopen')" :to="installUrl ?? undefined" target="_blank" external color="neutral" variant="soft" icon="i-lucide-external-link" />
            <UButton :label="t('widget.install.anotherDevice')" icon="i-lucide-qr-code" color="neutral" variant="ghost" @click="showQr" />
          </div>
        </div>

        <!-- Done -->
        <div v-else-if="stage === 'installed'" class="flex flex-col justify-center gap-3" role="status">
          <span class="flex size-10 items-center justify-center rounded-full bg-success/15 text-success">
            <UIcon name="i-lucide-check" class="size-5" />
          </span>
          <p class="text-base font-medium text-highlighted">{{ t('widget.install.doneTitle', { name }) }}</p>
          <p class="text-sm text-muted">{{ t('widget.install.doneBody') }}</p>
          <div class="flex flex-wrap gap-2">
            <UButton :label="t('widget.install.anotherDevice')" icon="i-lucide-qr-code" color="neutral" variant="soft" @click="showQr" />
            <UButton :label="t('common.close')" color="neutral" variant="ghost" @click="close" />
          </div>
        </div>

        <!-- Another device -->
        <div v-else-if="stage === 'qr'" class="flex flex-col items-center gap-3 text-center">
          <p class="text-base font-medium text-highlighted">{{ t('widget.install.qrTitle') }}</p>
          <template v-if="qrSecondsLeft > 0 && qrUrl">
            <WidgetsInstallQrCode :value="qrUrl" :label="t('widget.install.qrTitle')" />
            <p class="max-w-xs text-sm text-muted">{{ t('widget.install.qrBody') }}</p>
            <p class="text-xs text-dimmed tabular-nums">{{ t('widget.install.qrExpires', { time: qrCountdown }) }}</p>
            <UButton :label="copied ? t('common.linkCopied') : t('widget.install.copyLink')" icon="i-lucide-link-2" color="neutral" variant="ghost" size="xs" @click="copyLink(qrUrl)" />
          </template>
          <template v-else>
            <p class="text-sm text-muted">{{ t('widget.install.qrExpired') }}</p>
            <UButton :label="t('widget.install.qrNew')" icon="i-lucide-refresh-cw" @click="showQr" />
          </template>
          <UButton :label="t('widget.install.back')" color="neutral" variant="ghost" size="xs" @click="stage = 'edit'" />
        </div>

        <!-- A link they have to take elsewhere themselves -->
        <div v-else-if="stage === 'link'" class="flex flex-col justify-center gap-3">
          <p class="text-base font-medium text-highlighted">{{ t(`widget.install.link.${strategy.kind === 'android-intent' ? 'chrome' : strategy.kind === 'use-another-browser' ? 'anotherBrowser' : strategy.kind === 'open-in-browser' ? (strategy.browser === 'safari' ? 'safari' : 'browser') : 'blocked'}Title`) }}</p>
          <p class="text-sm text-muted">{{ t(`widget.install.link.${strategy.kind === 'android-intent' ? 'chrome' : strategy.kind === 'use-another-browser' ? 'anotherBrowser' : strategy.kind === 'open-in-browser' ? (strategy.browser === 'safari' ? 'safari' : 'browser') : 'blocked'}Body`) }}</p>
          <div class="flex flex-wrap gap-2">
            <UButton v-if="strategy.kind === 'android-intent' || opensWindow" :label="t('widget.install.openLink')" :to="installUrl ?? undefined" :target="strategy.kind === 'android-intent' ? undefined : '_blank'" external icon="i-lucide-external-link" />
            <UButton v-else :label="copied ? t('common.linkCopied') : t('widget.install.copyLink')" icon="i-lucide-link-2" @click="copyLink(installUrl)" />
            <UButton :label="t('widget.install.anotherDevice')" icon="i-lucide-qr-code" color="neutral" variant="soft" @click="showQr" />
          </div>
        </div>

        <!-- Failed -->
        <div v-else class="flex flex-col justify-center gap-3" role="alert">
          <p class="text-base font-medium text-highlighted">{{ t('widget.install.errorTitle') }}</p>
          <p class="text-sm text-muted">{{ failure }}</p>
          <div><UButton :label="t('widget.install.back')" color="neutral" variant="soft" @click="stage = 'edit'" /></div>
        </div>
      </div>
    </template>
  </UiModal>
</template>
