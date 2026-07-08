<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { EmbeddedMedia, WebEmbedBlock } from '~/widgets/embedMedia'

const props = defineProps<{ media: EmbeddedMedia }>()
const auth = useAuth()
const { openAuth } = useAuthModal()
const { ensureLoaded, runtimeConnFor } = useConnections()
const { connectionsOpen, connectionsTab, selectedVenueId } = useConnectionsPanel()

type WebEmbedCheckResponse = {
  finalUrl?: string
  embeddable?: boolean
  block?: WebEmbedBlock
}

type WebEmbedServerResponse = {
  html?: string
  finalUrl?: string
  truncated?: boolean
}

type WebEmbedRemoteResponse = {
  viewerUrl?: string
  provider?: string
  expiresAt?: string
}

const rootEl = ref<HTMLElement | null>(null)
const serverLoading = ref(false)
const serverHtml = ref('')
const serverError = ref<string | null>(null)
const remoteLoading = ref(false)
const remoteUrl = ref('')
const remoteError = ref<string | null>(null)
const remoteViewportMode = ref<'desktop' | 'fit'>('desktop')
const accessError = ref<string | null>(null)
const localBlock = ref<WebEmbedBlock | null>(null)
const cameraVideoEl = ref<HTMLVideoElement | null>(null)
const cameraStream = ref<MediaStream | null>(null)
const cameraLoading = ref(false)
const cameraError = ref('')
const cameraFacingMode = ref<'user' | 'environment'>('user')
const webZoom = ref(1)
const embedSize = ref({ width: 960, height: 640 })
let checkSeq = 0
let resizeObserver: ResizeObserver | null = null

const WEB_ZOOM_MIN = 0.5
const WEB_ZOOM_MAX = 2
const WEB_ZOOM_STEP = 0.1
const REMOTE_DESKTOP_VIEWPORT = { width: 1280, height: 900 }
const sponsorRequirement = 'Server service and Remote browser require signing in with the Sponsor plan.'
const signInRequirement = 'Sign in to use Server service and Remote browser. Sponsor plan is required.'
const browserbaseRequirement = 'Add a Browserbase key in Connectors > Services to use Remote Browser.'

const isSignedIn = computed(() => auth.isAuthenticated.value)
const browserbaseConnection = computed(() => {
  const conn = runtimeConnFor('browserbase')
  return conn?.apiKey?.trim() ? conn : null
})
const hasBrowserbaseConnection = computed(() => !!browserbaseConnection.value)
const cameraRunning = computed(() => !!cameraStream.value)
const cameraSupported = computed(() =>
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices &&
  typeof navigator.mediaDevices.getUserMedia === 'function'
)

const blockedWeb = computed(() =>
  props.media.kind === 'iframe' &&
  props.media.provider === 'web' &&
  !!(props.media.blocked || localBlock.value)
)

const blockedStatus = computed(() => {
  if (accessError.value && !isSignedIn.value) return accessError.value
  if (remoteError.value) return remoteError.value
  if (serverError.value && !hasBrowserbaseConnection.value) return browserbaseRequirement
  if (serverError.value) return 'Server service could not load this site. Use remote browser instead.'
  return ''
})

const remoteActionLabel = computed(() => {
  if (remoteLoading.value) return 'Opening...'
  return hasBrowserbaseConnection.value ? 'Remote browser' : 'Add Browserbase key'
})

const webZoomLabel = computed(() => `${Math.round(webZoom.value * 100)}%`)
const webZoomStyle = computed(() => ({
  '--web-embed-zoom': webZoom.value,
  '--web-embed-native-width': `${REMOTE_DESKTOP_VIEWPORT.width}px`,
  '--web-embed-native-height': `${REMOTE_DESKTOP_VIEWPORT.height}px`,
  '--web-embed-layout-width': `${Math.round(REMOTE_DESKTOP_VIEWPORT.width * webZoom.value)}px`,
  '--web-embed-layout-height': `${Math.round(REMOTE_DESKTOP_VIEWPORT.height * webZoom.value)}px`
} as Record<string, number | string>))

async function postJson<T>(url: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null) as { statusMessage?: string; message?: string } | null
    throw new Error(data?.statusMessage || data?.message || res.statusText || `HTTP ${res.status}`)
  }
  return await res.json() as T
}

async function checkWebBlock(): Promise<void> {
  const seq = ++checkSeq
  localBlock.value = null
  if (props.media.kind !== 'iframe' || props.media.provider !== 'web' || props.media.blocked) return
  if (typeof window === 'undefined' || typeof fetch !== 'function') return
  try {
    const check = await postJson<WebEmbedCheckResponse>('/api/embeds/web/check', { url: props.media.url })
    if (seq !== checkSeq) return
    localBlock.value = check.embeddable === false && check.block ? check.block : null
  } catch (err) {
    console.warn('[nexow] web embed component preflight failed', err)
  }
}

function stopCamera(): void {
  const stream = cameraStream.value
  if (stream) {
    for (const track of stream.getTracks()) track.stop()
  }
  cameraStream.value = null
  if (cameraVideoEl.value) cameraVideoEl.value.srcObject = null
}

async function startCamera(mode = cameraFacingMode.value): Promise<void> {
  cameraError.value = ''
  if (!cameraSupported.value) {
    cameraError.value = 'Camera is not available in this browser.'
    return
  }
  cameraLoading.value = true
  try {
    stopCamera()
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: mode } }
    })
    cameraFacingMode.value = mode
    cameraStream.value = stream
    await nextTick()
    if (cameraVideoEl.value) {
      cameraVideoEl.value.srcObject = stream
      await cameraVideoEl.value.play().catch(() => {})
    }
  } catch (err) {
    cameraError.value = err instanceof Error ? err.message : 'Camera permission was denied.'
    stopCamera()
  } finally {
    cameraLoading.value = false
  }
}

async function switchCamera(): Promise<void> {
  await startCamera(cameraFacingMode.value === 'user' ? 'environment' : 'user')
}

function clampDimension(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.round(value)))
}

function updateEmbedSize(): void {
  const rect = rootEl.value?.getBoundingClientRect()
  if (!rect || rect.width < 1 || rect.height < 1) return
  embedSize.value = {
    width: clampDimension(rect.width, 480, 1600),
    height: clampDimension(rect.height, 320, 1200)
  }
}

function remoteBrowserViewport(): { width: number; height: number } {
  updateEmbedSize()
  if (remoteViewportMode.value === 'desktop') return REMOTE_DESKTOP_VIEWPORT
  return {
    width: clampDimension(embedSize.value.width, 480, 1600),
    height: clampDimension(embedSize.value.height, 320, 1200)
  }
}

function requireAdvancedAccess(): boolean {
  if (isSignedIn.value) {
    accessError.value = null
    return true
  }
  accessError.value = signInRequirement
  openAuth('email')
  return false
}

function openAdvancedAuth(): void {
  accessError.value = signInRequirement
  openAuth('email')
}

function openBrowserbaseConnector(): void {
  connectionsOpen.value = true
  connectionsTab.value = 'services'
  selectedVenueId.value = 'browserbase'
}

async function useServerService(): Promise<void> {
  if (props.media.kind !== 'iframe' || props.media.provider !== 'web') return
  if (!requireAdvancedAccess()) return
  serverLoading.value = true
  serverError.value = null
  remoteError.value = null
  try {
    if (typeof window === 'undefined' || typeof fetch !== 'function') throw new Error('Server service is unavailable')
    const res = await postJson<WebEmbedServerResponse>('/api/embeds/web/server', { url: props.media.url })
    if (!res.html) throw new Error('Server service returned an empty preview')
    serverHtml.value = res.html
  } catch (err) {
    serverError.value = err instanceof Error ? err.message : String(err)
  } finally {
    serverLoading.value = false
  }
}

async function useRemoteBrowser(): Promise<void> {
  if (props.media.kind !== 'iframe' || props.media.provider !== 'web') return
  if (!requireAdvancedAccess()) return
  await ensureLoaded()
  const browserbase = browserbaseConnection.value
  if (!browserbase) {
    remoteError.value = browserbaseRequirement
    openBrowserbaseConnector()
    return
  }
  remoteLoading.value = true
  remoteError.value = null
  try {
    if (typeof window === 'undefined' || typeof fetch !== 'function') throw new Error('Remote browser is unavailable')
    const res = await postJson<WebEmbedRemoteResponse>('/api/embeds/web/remote-browser', {
      url: props.media.url,
      viewport: remoteBrowserViewport(),
      browserbase: {
        apiKey: browserbase.apiKey,
        projectId: browserbase.meta?.projectId
      }
    })
    if (!res.viewerUrl) throw new Error('Remote browser returned an empty viewer URL')
    remoteUrl.value = res.viewerUrl
    webZoom.value = 1
    serverHtml.value = ''
  } catch (err) {
    remoteError.value = err instanceof Error ? err.message : String(err)
  } finally {
    remoteLoading.value = false
  }
}

function clampWebZoom(value: number): number {
  return Math.min(WEB_ZOOM_MAX, Math.max(WEB_ZOOM_MIN, Number(value.toFixed(2))))
}

function changeWebZoom(delta: number): void {
  webZoom.value = clampWebZoom(webZoom.value + delta)
}

function resetWebZoom(): void {
  webZoom.value = 1
}

async function toggleRemoteViewportMode(): Promise<void> {
  remoteViewportMode.value = remoteViewportMode.value === 'desktop' ? 'fit' : 'desktop'
  if (remoteUrl.value) await useRemoteBrowser()
}

watch(
  () => props.media,
  () => {
    checkSeq++
    serverLoading.value = false
    serverHtml.value = ''
    serverError.value = null
    remoteLoading.value = false
    remoteUrl.value = ''
    remoteError.value = null
    remoteViewportMode.value = 'desktop'
    accessError.value = null
    webZoom.value = 1
    cameraError.value = ''
    cameraLoading.value = false
    if (props.media.kind === 'camera') {
      cameraFacingMode.value = props.media.facingMode ?? 'user'
    } else {
      stopCamera()
    }
    void checkWebBlock()
  },
  { immediate: true }
)

onMounted(() => {
  void ensureLoaded()
  updateEmbedSize()
  if (typeof ResizeObserver !== 'undefined' && rootEl.value) {
    resizeObserver = new ResizeObserver(updateEmbedSize)
    resizeObserver.observe(rootEl.value)
  }
})

onBeforeUnmount(() => {
  stopCamera()
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <div ref="rootEl" class="absolute inset-0 bg-black">
    <div
      v-if="media.kind === 'camera'"
      class="relative flex h-full w-full items-center justify-center overflow-hidden bg-black text-white"
    >
      <video
        v-show="cameraRunning"
        ref="cameraVideoEl"
        class="h-full w-full object-cover"
        autoplay
        playsinline
        muted
      />
      <div v-if="!cameraRunning" class="flex max-w-[20rem] flex-col items-center gap-3 px-5 text-center">
        <span class="flex size-10 items-center justify-center rounded-lg border border-white/10 bg-white/10 text-white">
          <UIcon name="i-lucide-camera" class="size-5" />
        </span>
        <div class="space-y-1">
          <p class="text-sm font-semibold">{{ media.title }}</p>
          <p class="text-xs leading-5 text-white/60">Camera stays local to this browser.</p>
        </div>
        <button
          type="button"
          class="web-embed-action-btn web-embed-toolbar-btn--server"
          :disabled="cameraLoading"
          @click="startCamera()"
        >
          <UIcon name="i-lucide-video" class="size-3.5 shrink-0" />
          <span>{{ cameraLoading ? 'Starting...' : 'Start camera' }}</span>
        </button>
        <p v-if="cameraError" class="text-xs leading-5 text-red-400">{{ cameraError }}</p>
      </div>
      <div v-else class="absolute right-2 top-2 z-10 flex items-center gap-1">
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral"
          :disabled="cameraLoading"
          @click="switchCamera"
        >
          <UIcon name="i-lucide-refresh-cw" class="size-3.5 shrink-0" />
          <span>Switch</span>
        </button>
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral"
          @click="stopCamera"
        >
          <UIcon name="i-lucide-video-off" class="size-3.5 shrink-0" />
          <span>Stop</span>
        </button>
      </div>
    </div>

    <div
      v-else-if="remoteUrl"
      class="web-embed-viewport bg-black"
      :class="{ 'web-embed-viewport--desktop': remoteViewportMode === 'desktop' }"
      :style="webZoomStyle"
    >
      <div class="web-embed-native">
        <div class="web-embed-scaled">
          <iframe
            :key="`remote:${remoteUrl}`"
            class="web-embed-frame border-0 bg-black"
            :src="remoteUrl"
            :title="`${media.title} remote browser`"
            allow="clipboard-read; clipboard-write; fullscreen; autoplay"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-pointer-lock"
            loading="lazy"
            referrerpolicy="no-referrer"
          />
        </div>
      </div>
    </div>

    <div
      v-else-if="blockedWeb && serverHtml"
      class="web-embed-viewport bg-white"
      :style="webZoomStyle"
    >
      <div class="web-embed-scaled">
        <iframe
          :key="`server:${media.url}`"
          class="web-embed-frame border-0 bg-white"
          :srcdoc="serverHtml"
          :title="`${media.title} server preview`"
          sandbox="allow-forms allow-popups"
          loading="lazy"
          referrerpolicy="no-referrer"
        />
      </div>
    </div>

    <div
      v-else-if="blockedWeb"
      class="flex h-full w-full items-center justify-center bg-default px-5 text-center text-default"
    >
      <div class="max-w-[22rem] space-y-3">
        <span class="web-embed-access-badge mx-auto">
          <UIcon name="i-lucide-gem" class="size-3.5" />
          <span>Sponsor plan</span>
        </span>
        <p class="text-sm font-semibold text-highlighted">
          This site blocks browser embeds.
        </p>
        <p class="text-xs leading-5 text-muted">
          {{ isSignedIn ? sponsorRequirement : signInRequirement }}
        </p>
        <div class="flex flex-wrap justify-center gap-1.5">
          <button
            v-if="!isSignedIn"
            type="button"
            class="web-embed-action-btn web-embed-action-btn--server"
            @click="openAdvancedAuth"
          >
            <UIcon name="i-lucide-log-in" class="size-3.5 shrink-0" />
            <span>Sign in to continue</span>
          </button>
          <button
            v-else-if="!serverError"
            type="button"
            class="web-embed-action-btn web-embed-action-btn--server"
            :disabled="serverLoading"
            @click="useServerService"
          >
            <UIcon name="i-lucide-server-cog" class="size-3.5 shrink-0" />
            <span>{{ serverLoading ? 'Loading...' : 'Use server service' }}</span>
          </button>
          <button
            v-else
            type="button"
            class="web-embed-action-btn web-embed-action-btn--remote"
            :disabled="remoteLoading"
            @click="useRemoteBrowser"
          >
            <UIcon
              :name="hasBrowserbaseConnection ? 'i-lucide-cloud-cog' : 'i-lucide-plug'"
              class="size-3.5 shrink-0"
            />
            <span>{{ remoteActionLabel }}</span>
          </button>
        </div>
        <p v-if="blockedStatus" class="text-xs leading-5 text-red-500">
          {{ blockedStatus }}
        </p>
      </div>
    </div>

    <div
      v-else-if="media.kind === 'iframe'"
      class="web-embed-viewport"
      :style="webZoomStyle"
    >
      <div class="web-embed-scaled">
        <iframe
          :key="`${media.provider}:${media.url}`"
          class="web-embed-frame border-0"
          :src="media.url"
          :title="media.title"
          :allow="media.allow"
          :sandbox="media.sandbox"
          :allowfullscreen="!media.allow.includes('fullscreen')"
          loading="lazy"
          :referrerpolicy="media.referrerPolicy || 'strict-origin-when-cross-origin'"
        />
      </div>
    </div>

    <div
      v-if="media.kind === 'iframe' && media.provider === 'web'"
      class="web-embed-toolbar absolute bottom-2 right-2 z-10 flex items-center gap-1"
    >
      <div
        v-if="remoteUrl || serverHtml || !blockedWeb"
        class="web-embed-zoom-group"
      >
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral web-embed-toolbar-btn--square"
          title="Zoom out"
          aria-label="Zoom out"
          :disabled="webZoom <= WEB_ZOOM_MIN"
          @click="changeWebZoom(-WEB_ZOOM_STEP)"
        >
          <UIcon name="i-lucide-zoom-out" class="size-3.5 shrink-0" />
        </button>
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral web-embed-zoom-reset"
          title="Reset zoom"
          aria-label="Reset zoom"
          @click="resetWebZoom"
        >
          {{ webZoomLabel }}
        </button>
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral web-embed-toolbar-btn--square"
          title="Zoom in"
          aria-label="Zoom in"
          :disabled="webZoom >= WEB_ZOOM_MAX"
          @click="changeWebZoom(WEB_ZOOM_STEP)"
        >
          <UIcon name="i-lucide-zoom-in" class="size-3.5 shrink-0" />
        </button>
      </div>

      <button
        v-if="remoteUrl"
        type="button"
        class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral web-embed-toolbar-btn--square"
        :title="remoteViewportMode === 'desktop' ? 'Use widget-sized viewport' : 'Use desktop viewport'"
        :aria-label="remoteViewportMode === 'desktop' ? 'Use widget-sized viewport' : 'Use desktop viewport'"
        :disabled="remoteLoading"
        @click="toggleRemoteViewportMode"
      >
        <UIcon :name="remoteViewportMode === 'desktop' ? 'i-lucide-monitor' : 'i-lucide-minimize-2'" class="size-3.5 shrink-0" />
      </button>

      <button
        v-if="remoteUrl"
        type="button"
        class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral web-embed-toolbar-btn--square"
        title="Reload remote browser"
        aria-label="Reload remote browser"
        :disabled="remoteLoading"
        @click="useRemoteBrowser"
      >
        <UIcon name="i-lucide-refresh-cw" class="size-3.5 shrink-0" />
      </button>

      <button
        v-if="!serverHtml && !remoteUrl && !blockedWeb"
        type="button"
        class="web-embed-toolbar-btn web-embed-toolbar-btn--server"
        :title="sponsorRequirement"
        :disabled="serverLoading"
        @click="useServerService"
      >
        <UIcon name="i-lucide-server-cog" class="size-3.5 shrink-0" />
        <span>{{ serverLoading ? 'Loading...' : 'Server service' }}</span>
      </button>
      <button
        v-if="!remoteUrl && (serverHtml || (!blockedWeb && serverError))"
        type="button"
        class="web-embed-toolbar-btn web-embed-toolbar-btn--remote"
        :title="hasBrowserbaseConnection ? sponsorRequirement : browserbaseRequirement"
        :disabled="remoteLoading"
        @click="useRemoteBrowser"
      >
        <UIcon
          :name="hasBrowserbaseConnection ? 'i-lucide-cloud-cog' : 'i-lucide-plug'"
          class="size-3.5 shrink-0"
        />
        <span>{{ remoteActionLabel }}</span>
      </button>
      <a
        class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral"
        :href="media.url"
        target="_blank"
        rel="noopener noreferrer"
      >
        <UIcon name="i-lucide-external-link" class="size-3.5 shrink-0" />
        <span>Open original</span>
      </a>
    </div>

    <video
      v-if="media.kind === 'video'"
      :key="`${media.provider}:${media.url}`"
      class="h-full w-full bg-black"
      :title="media.title"
      controls
      playsinline
      preload="metadata"
    >
      <source :src="media.url" :type="media.contentType">
    </video>
  </div>
</template>

<style scoped>
.web-embed-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.web-embed-native {
  position: absolute;
  inset: 0;
}

.web-embed-scaled {
  position: absolute;
  inset: 0;
  width: calc(100% / var(--web-embed-zoom));
  height: calc(100% / var(--web-embed-zoom));
  transform: scale(var(--web-embed-zoom));
  transform-origin: top left;
}

.web-embed-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.web-embed-viewport--desktop {
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in oklch, var(--ui-text-muted) 45%, transparent) transparent;
}

.web-embed-viewport--desktop .web-embed-native {
  position: relative;
  width: var(--web-embed-layout-width);
  height: var(--web-embed-layout-height);
  min-width: 100%;
  min-height: 100%;
}

.web-embed-viewport--desktop .web-embed-scaled {
  width: var(--web-embed-native-width);
  height: var(--web-embed-native-height);
}

.web-embed-viewport--desktop::-webkit-scrollbar {
  width: 0.5rem;
  height: 0.5rem;
}

.web-embed-viewport--desktop::-webkit-scrollbar-track {
  background: transparent;
}

.web-embed-viewport--desktop::-webkit-scrollbar-thumb {
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-text-muted) 38%, transparent);
}

.web-embed-access-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 1.75rem;
  padding: 0 0.625rem;
  border-radius: 9999px;
  color: #22c55e;
  background: color-mix(in oklch, #22c55e 12%, var(--ui-bg-elevated));
  border: 1px solid color-mix(in oklch, #22c55e 28%, transparent);
  font-size: 0.6875rem;
  font-weight: 650;
}

.web-embed-toolbar {
  opacity: 0.36;
  transition: opacity 0.16s ease;
}

.web-embed-toolbar:hover,
.web-embed-toolbar:focus-within {
  opacity: 1;
}

.web-embed-action-btn,
.web-embed-toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  border: 1px solid var(--ui-border);
  border-radius: 0.5rem;
  background: color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent);
  color: var(--ui-text-highlighted);
  cursor: pointer;
  box-shadow: 0 10px 24px -18px rgb(0 0 0 / 0.45);
  backdrop-filter: blur(16px) saturate(150%);
  -webkit-backdrop-filter: blur(16px) saturate(150%);
  transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease, transform 0.16s ease;
}

.web-embed-action-btn {
  min-height: 2rem;
  padding: 0 0.75rem;
  font-size: 0.75rem;
  font-weight: 650;
}

.web-embed-toolbar-btn {
  min-height: 1.75rem;
  padding: 0 0.55rem;
  font-size: 0.6875rem;
  font-weight: 650;
  text-decoration: none;
}

.web-embed-toolbar-btn--square {
  width: 1.75rem;
  padding: 0;
}

.web-embed-zoom-group {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  padding: 0.125rem;
  border: 1px solid var(--ui-border);
  border-radius: 0.625rem;
  background: color-mix(in oklch, var(--ui-bg-elevated) 82%, transparent);
  box-shadow: 0 10px 24px -18px rgb(0 0 0 / 0.45);
  backdrop-filter: blur(16px) saturate(150%);
  -webkit-backdrop-filter: blur(16px) saturate(150%);
}

.web-embed-zoom-reset {
  min-width: 2.75rem;
  font-variant-numeric: tabular-nums;
}

.web-embed-action-btn--server,
.web-embed-toolbar-btn--server {
  border-color: color-mix(in oklch, var(--ui-primary) 38%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-primary) 16%, var(--ui-bg-elevated));
  color: var(--ui-primary);
}

.web-embed-action-btn--remote,
.web-embed-toolbar-btn--remote {
  border-color: color-mix(in oklch, #22c55e 42%, var(--ui-border));
  background: color-mix(in oklch, #22c55e 16%, var(--ui-bg-elevated));
  color: #22c55e;
}

.web-embed-toolbar-btn--neutral {
  color: var(--ui-text-highlighted);
}

.web-embed-action-btn:hover,
.web-embed-toolbar-btn:hover {
  background: var(--ui-bg-accented);
  transform: translateY(-1px);
}

.web-embed-action-btn:focus-visible,
.web-embed-toolbar-btn:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--ui-primary) 70%, white);
  outline-offset: 2px;
}

.web-embed-action-btn:disabled,
.web-embed-toolbar-btn:disabled {
  cursor: not-allowed;
  opacity: 0.62;
  transform: none;
}
</style>
