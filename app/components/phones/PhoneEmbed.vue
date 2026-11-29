<script setup lang="ts">
// The Phone element's body: a handset — bezel, status line, the cloud Android
// device's screen, and the navigation chin — streamed into the widget box, plus
// every state around it (setting up, off, booting, saving, paused, gone).
//
// Mounted by Runtime.vue over the hidden sandbox when the widget's starter code
// calls ctx.embed.phone (see utils/dashboard/phoneWidget). Reads the phone row
// from the live store; writes nothing but intents (power) and acks (SMS
// delivered). The player's lifetime is this component's — the DEVICE keeps
// running when this unmounts (edit view, tiling, another screen) and the server
// saves it when nobody has watched it for a while. While mounted, it also DRIVES
// the row (the sync driver) — on deployments without a cron that is what boots,
// saves and idle-saves the phone.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { usePhones, type PhoneMessage } from '~/composables/phones/usePhones'
import { usePhoneWidgets } from '~/composables/phones/usePhoneWidgets'
import { usePhonePlayer } from '~/composables/phones/usePhonePlayer'
import { registerPhoneControl } from '~/composables/phones/phoneControlRegistry'
import { buttonMessages, oneTimeCode, pasteMessages, rotateMessage, simCommands, type DeviceButton } from '~/utils/phones/deviceInput'
import { uploadToPhone } from '~/utils/phones/fileUpload'
import { displayAspect, fitHandset, type HandsetLayout } from '~/utils/phones/letterbox'
import { phoneHasNumber } from '~/utils/phones/phoneKind'
import { phoneView, phoneViewTransitional } from '~/utils/phones/phoneView'
import { basebandSmsCommand } from '~/utils/phones/sms'

const props = defineProps<{ phoneId: string; widgetId: string; paused?: boolean }>()
const emit = defineEmits<{
  contextmenu: [e: { x: number; y: number }]
  focus: []
}>()

const { t } = useI18n({ useScope: 'global' })
const phones = usePhones()
const phoneWidgets = usePhoneWidgets()
const { openPlansSection } = useAccount()

const phone = computed(() => phones.get(props.phoneId))
const messages = phones.messages(props.phoneId)
/** A row without a country is the Android device alone — no number to show. */
const hasNumber = computed(() => !phone.value || phoneHasNumber(phone.value))
const phoneTag = computed(() =>
  hasNumber.value ? (phone.value?.phone_number ?? t('phones.embed.noNumberYet')) : t('phones.embed.androidOnly')
)

// Plain refs, not useTemplateRef — the latter breaks mountSuspended.
const rootEl = ref<HTMLElement | null>(null)
const playerEl = ref<HTMLDivElement | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const onScreen = useInViewport(rootEl)

const player = usePhonePlayer(
  () => props.phoneId,
  { session: (id) => phones.session(id), heartbeat: (id) => phones.heartbeat(id) }
)

const loading = ref(true)
const busy = ref(false)
const actionError = ref('')
const minuteCredits = ref<number | null>(null)
const idleMinutes = ref(10)
const now = ref(Date.now())

const view = computed(() => phoneView(phone.value, { loading: loading.value }))
const live = computed(() => view.value.kind === 'online' && player.state.value === 'streaming')

// ---- geometry ---------------------------------------------------------------------------

const layout = ref<HandsetLayout>({ frame: { x: 0, y: 0, w: 0, h: 0 }, screen: { x: 0, y: 0, w: 0, h: 0 } })
const aspect = computed(() => displayAspect(player.session.value?.display))
let resizeObserver: ResizeObserver | null = null

function measure(): void {
  const el = rootEl.value
  if (!el) return
  // Layout px, not getBoundingClientRect: the canvas zoom scales the rect, and the
  // frame is positioned inside that scale — a zoomed-in board would overflow the box.
  layout.value = fitHandset({ w: el.clientWidth, h: el.clientHeight }, aspect.value)
}
watch(aspect, measure)

const px = (r: { x: number; y: number; w: number; h: number }) => ({ left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` })
const framed = computed(() => layout.value.frame.w > layout.value.screen.w)
const frameStyle = computed(() => px(layout.value.frame))
const screenStyle = computed(() => px(layout.value.screen))
const chinStyle = computed(() => {
  const { frame, screen } = layout.value
  const top = screen.y + screen.h
  return { left: `${frame.x}px`, top: `${top}px`, width: `${frame.w}px`, height: `${frame.y + frame.h - top}px` }
})
const statusStyle = computed(() => {
  const { frame, screen } = layout.value
  return { left: `${frame.x}px`, top: `${frame.y}px`, width: `${frame.w}px`, height: `${screen.y - frame.y}px` }
})

// ---- streaming lifecycle (with grace for a hidden tab or a quick scroll away) -------

const wantStream = computed(() => view.value.kind === 'online' && !props.paused && !!playerEl.value)
const visibleNow = computed(() => wantStream.value && onScreen.value)
const shouldStream = ref(false)
let graceTimer: ReturnType<typeof setTimeout> | null = null
const HIDDEN_GRACE_MS = 120_000

watch(
  visibleNow,
  (vis) => {
    if (graceTimer) clearTimeout(graceTimer)
    graceTimer = null
    if (vis) {
      shouldStream.value = true
      return
    }
    // Out of view but still wanted (another tab, scrolled off): keep the stream a
    // while so coming back is instant; the heartbeat stops meanwhile, so the
    // server's idle clock is running.
    if (wantStream.value && shouldStream.value) {
      graceTimer = setTimeout(() => { shouldStream.value = false }, HIDDEN_GRACE_MS)
    } else {
      shouldStream.value = false
    }
  },
  { immediate: true }
)
watch(wantStream, (want) => { if (!want) shouldStream.value = false })

watch(
  [shouldStream, () => player.heldElsewhere.value],
  ([stream, elsewhere]) => {
    if (!stream || elsewhere) {
      if (player.state.value !== 'idle' && player.state.value !== 'yielded') player.disconnect()
      if (stream && elsewhere) player.state.value = 'yielded'
      return
    }
    if (['idle', 'yielded', 'error'].includes(player.state.value) && playerEl.value) void player.connect(playerEl.value)
  },
  { flush: 'post' }
)

function streamHere(): void {
  if (playerEl.value) void player.takeOver(playerEl.value)
}

function reconnect(): void {
  if (playerEl.value) void player.connect(playerEl.value)
}

// ---- the sync driver: an open view keeps the row moving --------------------------------

let stopDriving: (() => void) | null = null
const driveEvery = computed(() => {
  if (phoneViewTransitional(view.value.kind)) return 4000
  if (view.value.kind === 'waitingSlot') return 15_000
  if (view.value.kind === 'online') return 30_000
  return 0
})
watch(
  driveEvery,
  (every) => {
    stopDriving?.()
    stopDriving = every ? phones.drive(props.phoneId, every) : null
  },
  { immediate: true }
)

// ---- the device's SIM and its inbound SMS (holder only) ---------------------------------

const delivered = new Set<string>()
let delivering = false

async function deliverPending(): Promise<void> {
  if (delivering || !live.value) return
  delivering = true
  try {
    for (;;) {
      const next = [...messages.value].reverse().find((m) => !m.delivered_to_device_at && !delivered.has(m.id))
      if (!next || !live.value) return
      const command = basebandSmsCommand(next.from_number, next.body)
      if (command && !player.inject(command)) return
      delivered.add(next.id)
      try {
        await phones.ackMessage(props.phoneId, next.id)
      } catch {
        // best-effort: the session-local set keeps it from re-injecting
      }
    }
  } finally {
    delivering = false
  }
}

// A re-send clears delivered_to_device_at: let that message through again.
watch(
  () => messages.value.map((m) => `${m.id}:${m.delivered_to_device_at ? 1 : 0}`).join(','),
  () => {
    for (const m of messages.value) if (!m.delivered_to_device_at && delivered.has(m.id)) delivered.delete(m.id)
    void deliverPending()
  }
)

function stampSim(): void {
  const p = phone.value
  if (!p) return
  player.inject(simCommands({ phoneNumber: p.phone_number, countryCode: p.country_code }))
}

const offReady = player.onReady(() => {
  stampSim()
  void deliverPending()
})

// Transient "SMS from …" card when a message lands while streaming.
const toast = ref<(PhoneMessage & { code: string | null }) | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => messages.value[0]?.id,
  (id, prev) => {
    if (!id || !prev || id === prev || view.value.kind !== 'online') return
    const m = messages.value[0]!
    toast.value = { ...m, code: oneTimeCode(m.body) }
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { toast.value = null }, 8000)
  }
)
const unread = computed(() => messages.value.filter((m) => !m.delivered_to_device_at).length)
const inboxOpen = ref(false)

async function copyCode(code: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(code)
  } catch {
    // shown on screen anyway
  }
}

// ---- "still using this phone?" -----------------------------------------------------------

const IDLE_PROMPT_MS = 30 * 60_000
let lastInput = Date.now()
const idlePrompt = ref(false)

function noteInput(): void {
  lastInput = Date.now()
  if (idlePrompt.value) keepUsing()
}

function keepUsing(): void {
  idlePrompt.value = false
  lastInput = Date.now()
  player.setWatching(true)
}

// ---- actions --------------------------------------------------------------------------------

function messageFor(err: unknown, fallbackKey: string): string {
  const code = (err as { code?: string } | null)?.code
  const known = ['insufficient_credits', 'online_limit', 'no_slots', 'plan_required', 'rent_unpaid', 'not_ready', 'not_found']
  if (code && known.includes(code)) return t(`phones.actionErrors.${code}`)
  return t(fallbackKey)
}

async function run(action: () => Promise<unknown>, failKey = 'phones.powerFailed'): Promise<void> {
  if (busy.value) return
  busy.value = true
  actionError.value = ''
  try {
    await action()
  } catch (err) {
    actionError.value = messageFor(err, failKey)
  } finally {
    busy.value = false
  }
}

const powerOn = () => run(() => phones.power(props.phoneId, true))
const powerOff = () => run(() => phones.power(props.phoneId, false))
const restart = () => run(async () => {
  await phones.power(props.phoneId, false)
  await phones.power(props.phoneId, true)
})
const retry = () => run(async () => {
  if (phone.value?.status === 'error') await phones.retry(props.phoneId)
  else await phones.sync(props.phoneId)
}, 'phones.retryFailed')
const remove = () => run(() => phones.remove(props.phoneId), 'phones.editor.deleteFailed')
const topUp = () => openPlansSection('packs')

// Device tools.
const press = (button: DeviceButton) => { player.send(buttonMessages(button)) }
const rotate = () => { player.send([rotateMessage()]) }

async function pasteFromClipboard(): Promise<void> {
  let text = ''
  try {
    text = await navigator.clipboard.readText()
  } catch {
    typing.value = true
    return
  }
  const msgs = pasteMessages(text)
  if (msgs) player.send(msgs)
}

const typing = ref(false)
const typed = ref('')
function sendTyped(): void {
  const msgs = pasteMessages(typed.value)
  if (msgs && player.send(msgs)) {
    typed.value = ''
    typing.value = false
  }
}

function screenshot(): void {
  const video = player.video()
  if (!video || !video.videoWidth) return
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  canvas.getContext('2d')?.drawImage(video, 0, 0)
  canvas.toBlob((blob) => {
    if (!blob) return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `phone-${new Date().toISOString().replace(/[:.]/g, '-')}.png`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  }, 'image/png')
}

// Files: an APK installs, anything else lands in Download.
const upload = ref<{ name: string; fraction: number | null; state: 'sending' | 'done' | 'failed' } | null>(null)
const canUpload = computed(() => !!player.session.value?.fileUploadUrl)

async function sendFile(file: File): Promise<void> {
  const s = player.session.value
  if (!s?.fileUploadUrl || !live.value) return
  upload.value = { name: file.name, fraction: null, state: 'sending' }
  try {
    await uploadToPhone({
      url: s.fileUploadUrl,
      token: s.accessToken,
      file,
      onProgress: (p) => { if (upload.value) upload.value = { ...upload.value, fraction: p.fraction ?? upload.value.fraction } }
    })
    upload.value = { name: file.name, fraction: 1, state: 'done' }
  } catch {
    upload.value = { name: file.name, fraction: null, state: 'failed' }
  }
  setTimeout(() => { if (upload.value?.state !== 'sending') upload.value = null }, 4000)
}

function pickFile(): void {
  fileInput.value?.click()
}

function onFilePicked(e: Event): void {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void sendFile(file)
}

const dragging = ref(false)
function onDrop(e: DragEvent): void {
  dragging.value = false
  const file = e.dataTransfer?.files?.[0]
  if (file) void sendFile(file)
}

// Fullscreen on the whole handset, chin included.
const isFullscreen = ref(false)
function toggleFullscreen(): void {
  const el = rootEl.value
  if (!el) return
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
  else void el.requestFullscreen?.().catch(() => {})
}
function onFullscreenChange(): void {
  isFullscreen.value = document.fullscreenElement === rootEl.value
}

function onContextMenu(e: MouseEvent): void {
  // Capture phase: the player's mouse plugin swallows right-clicks on the video.
  e.preventDefault()
  e.stopPropagation()
  emit('contextmenu', { x: e.clientX, y: e.clientY })
}

// ---- status line -----------------------------------------------------------------------------

const sessionClock = computed(() => {
  const since = phone.value?.online_since ? Date.parse(phone.value.online_since) : Number.NaN
  if (!Number.isFinite(since)) return ''
  const s = Math.max(0, Math.floor((now.value - since) / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`
})
const statusLabel = computed(() => {
  switch (view.value.kind) {
    case 'online':
      return player.state.value === 'streaming' ? t('phones.status.online') : player.state.value === 'reconnecting' ? t('phones.screen.reconnecting') : t('phones.embed.connecting')
    case 'starting':
    case 'pending':
    case 'waitingSlot':
      return t('phones.status.starting')
    case 'saving':
      return t('phones.status.stopping')
    case 'provisioning':
      return t('phones.status.provisioning')
    default:
      return ''
  }
})

// ---- mount ---------------------------------------------------------------------------------

let ticker: ReturnType<typeof setInterval> | null = null

// The Copilot's `phone` tool reaches this mount through the registry.
const driven = ref(false)
let drivenTimer: ReturnType<typeof setTimeout> | null = null
let offControl: (() => void) | null = null

onMounted(async () => {
  phoneWidgets.set(props.widgetId, props.phoneId)
  offControl = registerPhoneControl(props.phoneId, {
    widgetId: props.widgetId,
    live: () => live.value,
    heldElsewhere: () => player.state.value === 'yielded' || player.heldElsewhere.value,
    streamHere,
    send: (msgs) => player.send(msgs),
    video: () => player.video(),
    touch: noteInput,
    setDriven: (on) => {
      // Lingers a few seconds after each action, so a multi-step task reads as one.
      if (drivenTimer) clearTimeout(drivenTimer)
      driven.value = true
      if (!on) drivenTimer = setTimeout(() => { driven.value = false }, 4000)
    }
  })
  measure()
  if (typeof ResizeObserver !== 'undefined' && rootEl.value) {
    resizeObserver = new ResizeObserver(measure)
    resizeObserver.observe(rootEl.value)
  }
  document.addEventListener('fullscreenchange', onFullscreenChange)
  ticker = setInterval(() => {
    now.value = Date.now()
    if (live.value && !idlePrompt.value && Date.now() - lastInput > IDLE_PROMPT_MS) {
      idlePrompt.value = true
      player.setWatching(false)
    }
  }, 1000)
  void phones.countries().then((c) => {
    minuteCredits.value = c.minuteCredits
    if (c.idleMinutes) idleMinutes.value = c.idleMinutes
  }).catch(() => {})
  try {
    await phones.ensure(props.phoneId)
    await phones.loadMessages(props.phoneId)
  } finally {
    loading.value = false
  }
})

onBeforeUnmount(() => {
  offControl?.()
  if (drivenTimer) clearTimeout(drivenTimer)
  player.disconnect()
  offReady()
  stopDriving?.()
  resizeObserver?.disconnect()
  resizeObserver = null
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  if (graceTimer) clearTimeout(graceTimer)
  if (toastTimer) clearTimeout(toastTimer)
  if (ticker) clearInterval(ticker)
})

defineExpose({ view, player })
</script>

<template>
  <div
    ref="rootEl"
    class="phone-embed absolute inset-0 overflow-hidden text-white"
    :class="isFullscreen ? 'bg-black' : ''"
    data-phone-embed
    @contextmenu.capture="onContextMenu"
    @pointerdown.capture="noteInput"
    @keydown.capture="noteInput"
    @wheel.passive="noteInput"
    @pointerdown="emit('focus')"
    @keydown.stop
  >
    <!-- The handset body, with its side keys: volume on the left, power on the
         right — power wakes/locks the screen while live, boots the phone while off. -->
    <div v-if="framed" class="phone-frame absolute" :style="frameStyle">
      <button
        type="button"
        class="phone-side-key phone-side-key--right"
        style="top: 24%; height: 3.2rem"
        :aria-label="live ? t('phones.controls.lock') : t('phones.embed.powerOn')"
        :title="live ? t('phones.controls.lock') : t('phones.embed.powerOn')"
        :disabled="busy || (!live && !['off', 'paused'].includes(view.kind))"
        data-phone-side-power
        @click="live ? press('power') : powerOn()"
      />
      <button
        type="button"
        class="phone-side-key phone-side-key--left"
        style="top: 20%; height: 2.4rem"
        :aria-label="t('phones.controls.volumeUp')"
        :disabled="!live"
        @click="press('volumeUp')"
      />
      <button
        type="button"
        class="phone-side-key phone-side-key--left"
        style="top: calc(20% + 2.8rem); height: 2.4rem"
        :aria-label="t('phones.controls.volumeDown')"
        :disabled="!live"
        @click="press('volumeDown')"
      />
    </div>

    <!-- Status line: live dot + session clock, and the number. -->
    <div v-if="framed" class="pointer-events-none absolute flex items-center justify-between gap-2 px-3 text-[10px]" :style="statusStyle">
      <span class="flex min-w-0 items-center gap-1 text-white/70">
        <span v-if="view.kind === 'online'" class="size-1.5 shrink-0 rounded-full" :class="live ? 'bg-emerald-400' : 'animate-pulse bg-amber-400'" />
        <span class="truncate">{{ statusLabel }}</span>
        <span v-if="view.kind === 'online' && sessionClock" class="font-mono tabular-nums text-white/50">{{ sessionClock }}</span>
      </span>
      <span class="truncate font-medium text-white/60" data-phone-tag>{{ phoneTag }}</span>
    </div>

    <!-- The screen: the stream (kept mounted while online so the player's element
         survives state flips) and everything painted over it. -->
    <div class="phone-screen-slot absolute overflow-hidden" :class="framed ? 'rounded-[14px]' : ''" :style="screenStyle">
      <div
        v-show="view.kind === 'online'"
        :key="phoneId"
        ref="playerEl"
        class="phone-embed-player absolute inset-0"
        @dragover.prevent="dragging = live"
        @dragleave="dragging = false"
        @drop.prevent="onDrop"
      />

      <!-- Online, the stream not up (yet / here / any more). -->
      <div
        v-if="view.kind === 'online' && player.state.value !== 'streaming' && player.state.value !== 'reconnecting'"
        class="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-black/85 px-5 text-center"
      >
        <template v-if="player.state.value === 'yielded' || player.heldElsewhere.value">
          <UIcon name="i-lucide-monitor-smartphone" class="size-7 text-white/70" />
          <p class="text-xs text-white/80">{{ t('phones.embed.streamingElsewhere') }}</p>
          <button type="button" class="phone-pill" @click="streamHere">{{ t('phones.embed.streamHere') }}</button>
        </template>
        <template v-else-if="player.state.value === 'error'">
          <UIcon name="i-lucide-wifi-off" class="size-7 text-amber-300" />
          <p class="text-xs text-white/80">{{ player.error.value ? t(`phones.player.errors.${({ 'load-failed': 'loadFailed', 'session-failed': 'sessionFailed', 'bad-token': 'badToken', 'ice-failed': 'iceFailed' } as Record<string, string>)[player.error.value.code] ?? player.error.value.code}`) : '' }}</p>
          <p class="text-[11px] text-white/50">{{ t('phones.screen.streamErrorHint') }}</p>
          <button type="button" class="phone-pill phone-pill--primary" @click="reconnect">{{ t('phones.embed.retry') }}</button>
        </template>
        <template v-else-if="!onScreen || paused">
          <UIcon name="i-lucide-smartphone" class="size-6 text-white/60" />
        </template>
        <template v-else>
          <UIcon name="i-lucide-loader-circle" class="size-7 animate-spin text-white/70" />
          <p class="text-xs text-white/75">{{ player.state.value === 'loading' ? t('phones.embed.loadingPlayer') : t('phones.embed.connecting') }}</p>
        </template>
      </div>

      <!-- The Copilot is operating the device. -->
      <div
        v-if="driven"
        class="pointer-events-none absolute inset-x-0 top-2 z-10 mx-auto flex w-fit items-center gap-1.5 rounded-full bg-(--ui-primary)/85 px-3 py-1 text-[11px] font-medium text-white shadow backdrop-blur"
        data-phone-driven
      >
        <span class="size-1.5 animate-pulse rounded-full bg-white" />
        {{ t('phones.embed.copilotDriving') }}
      </div>

      <!-- A dropped socket: a NON-blocking banner — the last frame stays usable. -->
      <div
        v-if="view.kind === 'online' && player.state.value === 'reconnecting'"
        class="pointer-events-none absolute inset-x-2 top-2 flex items-center justify-center gap-1.5 rounded-full bg-black/70 px-3 py-1 text-[11px] text-white/85 backdrop-blur"
      >
        <UIcon name="i-lucide-loader-circle" class="size-3.5 animate-spin" />
        {{ t('phones.screen.reconnecting') }}
      </div>

      <!-- Drop a file to send it. -->
      <div v-if="dragging" class="pointer-events-none absolute inset-2 flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-white/60 bg-black/60 text-center">
        <UIcon name="i-lucide-upload" class="size-7" />
        <p class="text-xs">{{ t('phones.upload.drop') }}</p>
      </div>

      <!-- Upload progress. -->
      <div v-if="upload" class="absolute inset-x-2 bottom-2 rounded-lg bg-black/75 px-3 py-2 text-left backdrop-blur" data-phone-upload>
        <p class="truncate text-[11px] font-medium">{{ upload.state === 'done' ? t('phones.upload.done', { name: upload.name }) : upload.state === 'failed' ? t('phones.upload.failed', { name: upload.name }) : t('phones.upload.sending', { name: upload.name }) }}</p>
        <div v-if="upload.state === 'sending'" class="mt-1 h-1 overflow-hidden rounded-full bg-white/15">
          <div class="h-full rounded-full bg-(--ui-primary) transition-[width]" :class="upload.fraction === null ? 'w-1/3 animate-pulse' : ''" :style="upload.fraction !== null ? { width: `${Math.round(upload.fraction * 100)}%` } : {}" />
        </div>
      </div>

      <!-- New SMS. -->
      <Transition name="phone-toast">
        <div v-if="toast && view.kind === 'online'" class="absolute inset-x-2 top-2 rounded-xl bg-black/75 px-3 py-2 text-left backdrop-blur">
          <p class="text-[10px] font-semibold text-white/65">{{ t('phones.embed.smsFrom', { from: toast.from_number }) }}</p>
          <p class="line-clamp-2 text-xs text-white">{{ toast.body }}</p>
          <button v-if="toast.code" type="button" class="mt-1 inline-flex items-center gap-1 rounded-md bg-white/15 px-2 py-0.5 font-mono text-xs font-semibold tracking-widest hover:bg-white/25" @click="copyCode(toast.code)">
            {{ toast.code }} <UIcon name="i-lucide-copy" class="size-3" />
          </button>
        </div>
      </Transition>

      <!-- Still there? -->
      <div v-if="idlePrompt && view.kind === 'online'" class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/80 px-5 text-center">
        <UIcon name="i-lucide-coffee" class="size-7 text-white/75" />
        <p class="text-sm font-semibold">{{ t('phones.idle.title') }}</p>
        <p class="text-xs text-white/60">{{ t('phones.idle.body', { minutes: idleMinutes }) }}</p>
        <button type="button" class="phone-pill phone-pill--primary" @click="keepUsing">{{ t('phones.idle.keep') }}</button>
      </div>

      <!-- Type into the device (works where the clipboard cannot be read). -->
      <form v-if="typing && live" class="absolute inset-x-2 bottom-2 flex flex-col gap-1.5 rounded-xl bg-[#11161d]/95 p-2 backdrop-blur" @submit.prevent="sendTyped">
        <textarea
          v-model="typed"
          rows="2"
          class="w-full resize-none rounded-md bg-white/10 px-2 py-1 text-xs text-white outline-none placeholder:text-white/40 focus:ring-1 focus:ring-white/30"
          :placeholder="t('phones.typing.placeholder')"
          autofocus
          @keydown.stop
        />
        <div class="flex justify-end gap-1.5">
          <button type="button" class="phone-pill" @click="typing = false">{{ t('phones.screen.cancel') }}</button>
          <button type="submit" class="phone-pill phone-pill--primary" :disabled="!typed">{{ t('phones.typing.send') }}</button>
        </div>
      </form>

      <!-- Inbox. -->
      <Transition name="phone-sheet">
        <PhonesPhoneInboxSheet
          v-if="inboxOpen"
          :phone-id="phoneId"
          :phone-number="phone?.phone_number ?? null"
          @close="inboxOpen = false"
        />
      </Transition>

      <!-- Everything that is not the stream. -->
      <PhonesPhoneScreenStates
        v-if="view.kind !== 'online'"
        :view="view"
        :phone="phone"
        :has-number="hasNumber"
        :phone-tag="phoneTag"
        :minute-credits="minuteCredits"
        :busy="busy"
        :action-error="actionError"
        :now="now"
        :idle-minutes="idleMinutes"
        @power-on="powerOn"
        @power-off="powerOff"
        @retry="retry"
        @top-up="topUp"
        @delete="remove"
      />
      <p
        v-else-if="actionError"
        class="pointer-events-none absolute inset-x-2 bottom-2 rounded-lg bg-black/75 px-3 py-1.5 text-[11px] text-amber-300"
        data-phone-action-error
      >{{ actionError }}</p>
    </div>

    <!-- The chin: Android navigation + tools. -->
    <div v-if="framed" class="absolute" :style="chinStyle">
      <PhonesPhoneControls
        :live="live"
        :muted="player.muted.value"
        :has-number="hasNumber"
        :unread="unread"
        :can-upload="canUpload"
        :fullscreen="isFullscreen"
        @back="press('back')"
        @home="press('home')"
        @recents="press('recents')"
        @rotate="rotate"
        @volume-up="press('volumeUp')"
        @volume-down="press('volumeDown')"
        @mute="player.setMuted"
        @screenshot="screenshot"
        @paste="pasteFromClipboard"
        @type="typing = true"
        @upload="pickFile"
        @fullscreen="toggleFullscreen"
        @inbox="inboxOpen = !inboxOpen"
        @power-off="powerOff"
        @restart="restart"
      />
    </div>

    <input ref="fileInput" type="file" class="hidden" @change="onFilePicked">
  </div>
</template>

<style scoped>
.phone-frame {
  border-radius: 26px;
  background: linear-gradient(160deg, #23272e 0%, #101317 45%, #0a0c0f 100%);
  box-shadow:
    inset 0 0 0 1px rgb(255 255 255 / 0.08),
    inset 0 1px 0 rgb(255 255 255 / 0.12),
    0 12px 30px -12px rgb(0 0 0 / 0.6);
}
.phone-screen-slot {
  background: #000;
}
.phone-side-key {
  position: absolute;
  width: 4px;
  border-radius: 2px;
  background: linear-gradient(180deg, #3a3f47, #22262c);
  transition: background-color 120ms, transform 80ms;
}
.phone-side-key::after {
  /* a finger-sized hit area around a 4 px key */
  content: '';
  position: absolute;
  inset: -4px -10px;
}
.phone-side-key--right {
  right: 1px;
}
.phone-side-key--left {
  left: 1px;
}
.phone-side-key:hover:not(:disabled) {
  background: #5b626c;
}
.phone-side-key:active:not(:disabled) {
  transform: scaleX(0.7);
}
.phone-side-key:disabled {
  cursor: default;
}
.phone-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  border-radius: 9999px;
  border: 1px solid rgb(255 255 255 / 0.2);
  background: rgb(255 255 255 / 0.1);
  padding: 0.35rem 0.85rem;
  font-size: 12px;
  font-weight: 500;
  color: #fff;
}
.phone-pill:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.2);
}
.phone-pill:disabled {
  opacity: 0.5;
}
.phone-pill--primary {
  background: var(--ui-primary, #3b82f6);
  border-color: transparent;
}
.phone-toast-enter-active,
.phone-toast-leave-active {
  transition: opacity 160ms ease, transform 160ms ease;
}
.phone-toast-enter-from,
.phone-toast-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
.phone-sheet-enter-active,
.phone-sheet-leave-active {
  transition: transform 200ms ease, opacity 200ms ease;
}
.phone-sheet-enter-from,
.phone-sheet-leave-to {
  transform: translateY(100%);
  opacity: 0;
}
/* The player owns the subtree under .phone-embed-player. Its stylesheet is NOT
   imported (378 KB of toolbar icons); these are the few rules the video needs. */
.phone-embed-player :deep(.gm-wrapper),
.phone-embed-player :deep(.player-screen-wrapper),
.phone-embed-player :deep(.gm-video-wrapper) {
  width: 100%;
  height: 100%;
  position: relative;
  background: #000;
}
.phone-embed-player :deep(video.gm-video),
.phone-embed-player :deep(.gm-video) {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
  outline: none;
  touch-action: none;
}
.phone-embed-player :deep(.gm-toolbar-wrapper),
.phone-embed-player :deep(.gm-floating-toolbar-wrapper),
.phone-embed-player :deep(.gm-toolbar) {
  display: none !important;
}
.phone-embed-player :deep(.gm-click-to-display),
.phone-embed-player :deep(.gm-click-to-unmute),
.phone-embed-player :deep(.gm-overlay-cant-connect) {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font: 12px ui-sans-serif, system-ui, sans-serif;
  background: rgb(0 0 0 / 0.6);
  cursor: pointer;
}
</style>
