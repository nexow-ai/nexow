<script setup lang="ts">
// The Phone element's body: the cloud Android device, streamed into the widget
// box — and every state around it (setting up, off, starting, paused, gone).
//
// Mounted by Runtime.vue over the hidden sandbox when the widget's starter code
// calls ctx.embed.phone (see utils/dashboard/phoneWidget). Reads the phone row
// from the live store; writes nothing but intents (power) and acks (SMS
// delivered). The player's lifetime is this component's — the DEVICE keeps
// running when this unmounts (edit view, tiling, another screen) and the server
// saves it when nobody has watched it for a while.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { usePhones, type PhoneMessage } from '~/composables/phones/usePhones'
import { usePhoneWidgets } from '~/composables/phones/usePhoneWidgets'
import { usePhonePlayer } from '~/composables/phones/usePhonePlayer'
import { fitAspect, type LetterboxRect } from '~/utils/phones/letterbox'
import { phoneHasNumber } from '~/utils/phones/phoneKind'
import { basebandSmsCommand } from '~/utils/phones/sms'

const props = defineProps<{ phoneId: string; widgetId: string; paused?: boolean }>()
const emit = defineEmits<{
  contextmenu: [e: { x: number; y: number }]
  focus: []
}>()

const { t } = useI18n({ useScope: 'global' })
const phones = usePhones()
const phoneWidgets = usePhoneWidgets()
const { openAccountTab } = useAccount()

const phone = computed(() => phones.get(props.phoneId))
const messages = phones.messages(props.phoneId)
/** A row without a country is the Android device alone — no number to show. */
const hasNumber = computed(() => !phone.value || phoneHasNumber(phone.value))
/** What the chip and the off screen call the phone. */
const phoneTag = computed(() =>
  hasNumber.value ? (phone.value?.phone_number ?? t('phones.embed.noNumberYet')) : t('phones.embed.androidOnly')
)

// Plain refs, not useTemplateRef — the latter breaks mountSuspended.
const rootEl = ref<HTMLElement | null>(null)
const playerEl = ref<HTMLDivElement | null>(null)
const onScreen = useInViewport(rootEl)

const player = usePhonePlayer(
  () => props.phoneId,
  { session: (id) => phones.session(id), heartbeat: (id) => phones.heartbeat(id) }
)

const loading = ref(true)
const gone = ref(false)
const busy = ref(false)
const actionError = ref('')

// ---- letterbox ------------------------------------------------------------------------

const box = ref<LetterboxRect>({ x: 0, y: 0, w: 0, h: 0 })
let resizeObserver: ResizeObserver | null = null

function measure(): void {
  const el = rootEl.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  box.value = fitAspect({ w: rect.width, h: rect.height })
}

const playerStyle = computed(() => ({
  left: `${box.value.x}px`,
  top: `${box.value.y}px`,
  width: `${box.value.w}px`,
  height: `${box.value.h}px`
}))

// ---- the view ---------------------------------------------------------------------------

type View =
  | 'loading'
  | 'gone'
  | 'provisioning'
  | 'error'
  | 'suspended'
  | 'creditsPaused'
  | 'providerPaused'
  | 'off'
  | 'starting'
  | 'online'
  | 'saving'
  | 'deleting'

const view = computed<View>(() => {
  // The row wins whenever there is one: a phone created on another device a beat
  // before this mounted arrives over Realtime after the first lookup said "none".
  const p = phone.value
  if (!p) return loading.value && !gone.value ? 'loading' : 'gone'
  switch (p.status) {
    case 'provisioning':
      return 'provisioning'
    case 'error':
      return 'error'
    case 'suspended':
      return 'suspended'
    case 'starting':
      return 'starting'
    case 'online':
      return p.power === 'on' ? 'online' : 'saving'
    case 'stopping':
      return 'saving'
    case 'deleting':
      return 'deleting'
    case 'ready':
    default:
      if (p.pause_reason === 'credits') return 'creditsPaused'
      if (p.pause_reason === 'provider') return 'providerPaused'
      return 'off'
  }
})

const provisioningSteps = computed(() =>
  hasNumber.value ? (['number', 'image', 'recipe'] as const) : (['image', 'recipe'] as const)
)
const provisioningIndex = computed(() => {
  const phase = phone.value?.phase ?? (hasNumber.value ? 'rent' : 'image')
  const step = phase === 'rent' || phase === 'number' ? 'number' : phase === 'image' || phase === 'image_wait' ? 'image' : 'recipe'
  return Math.max(0, (provisioningSteps.value as readonly string[]).indexOf(step))
})

const errorText = computed(() => {
  const code = phone.value?.error ?? ''
  const known = ['insufficient_credits', 'regulatory', 'no_numbers', 'country_unavailable', 'numbers_not_configured', 'image_timeout', 'image_failed', 'no_slots', 'start_timeout', 'device_lost', 'save_failed']
  return known.includes(code) ? t(`phones.embed.errors.${code}`) : code || t('phones.embed.errors.generic')
})

const minuteCredits = ref<number | null>(null)

// ---- streaming lifecycle -------------------------------------------------------------------

const shouldStream = computed(
  () => view.value === 'online' && !props.paused && onScreen.value && !!playerEl.value
)

watch(
  [shouldStream, () => player.heldElsewhere.value],
  ([stream, elsewhere]) => {
    if (!stream || elsewhere) {
      if (player.state.value !== 'idle' && player.state.value !== 'yielded') player.disconnect()
      if (!stream) return
      if (elsewhere) player.state.value = 'yielded'
      return
    }
    if (player.state.value === 'idle' || player.state.value === 'yielded' || player.state.value === 'error') {
      if (playerEl.value) void player.connect(playerEl.value)
    }
  },
  { flush: 'post' }
)

function streamHere(): void {
  if (playerEl.value) void player.takeOver(playerEl.value)
}

// ---- SMS injection (holder only) -----------------------------------------------------------

const injected = new Set<string>()

async function deliverPending(): Promise<void> {
  if (player.state.value !== 'streaming') return
  const pending = [...messages.value].filter((m) => !m.delivered_to_device_at && !injected.has(m.id)).reverse()
  for (const m of pending) {
    const command = basebandSmsCommand(m.from_number, m.body)
    if (!command) {
      injected.add(m.id)
      continue
    }
    if (!player.inject(command)) return
    injected.add(m.id)
    try {
      await phones.ackMessage(props.phoneId, m.id)
    } catch {
      // The ack is best-effort; the session-local set keeps it from re-injecting.
    }
  }
}

watch([() => player.state.value, () => messages.value], () => { void deliverPending() })

// Transient "SMS from …" chip when a message lands while streaming.
const toast = ref<PhoneMessage | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => messages.value[0]?.id,
  (id, prev) => {
    if (!id || !prev || id === prev || view.value !== 'online') return
    toast.value = messages.value[0] ?? null
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { toast.value = null }, 6000)
  }
)

// ---- actions ----------------------------------------------------------------------------------

async function run(action: () => Promise<unknown>, failKey = 'phones.powerFailed'): Promise<void> {
  if (busy.value) return
  busy.value = true
  actionError.value = ''
  try {
    await action()
  } catch (err) {
    actionError.value = err instanceof Error && err.message ? err.message : t(failKey)
  } finally {
    busy.value = false
  }
}

const powerOn = () => run(() => phones.power(props.phoneId, true))
const powerOff = () => run(() => phones.power(props.phoneId, false))
const retry = () => run(async () => {
  if (phone.value?.status === 'error') await phones.retry(props.phoneId)
  else await phones.sync(props.phoneId)
})
const topUp = () => openAccountTab('plans')

// While the row is in a transition, ask the server to advance it: the only
// driver on a deployment without the cron, and a faster one everywhere.
const transitional = computed(() => ['provisioning', 'starting', 'saving', 'deleting'].includes(view.value))
let syncTimer: ReturnType<typeof setInterval> | null = null
watch(
  transitional,
  (on) => {
    if (syncTimer) clearInterval(syncTimer)
    syncTimer = null
    if (!on) return
    syncTimer = setInterval(() => {
      void phones.sync(props.phoneId).then((row) => {
        if (row === null && !phones.get(props.phoneId)) gone.value = true
      }).catch(() => {})
    }, 4000)
  },
  { immediate: true }
)

function onContextMenu(e: MouseEvent): void {
  // Capture phase: the player's mouse plugin swallows right-clicks on the video.
  e.preventDefault()
  e.stopPropagation()
  emit('contextmenu', { x: e.clientX, y: e.clientY })
}

onMounted(async () => {
  phoneWidgets.set(props.widgetId, props.phoneId)
  measure()
  if (typeof ResizeObserver !== 'undefined' && rootEl.value) {
    resizeObserver = new ResizeObserver(measure)
    resizeObserver.observe(rootEl.value)
  }
  void phones.countries().then((c) => { minuteCredits.value = c.minuteCredits }).catch(() => {})
  try {
    const row = await phones.ensure(props.phoneId)
    if (!row) gone.value = true
    await phones.loadMessages(props.phoneId)
  } finally {
    loading.value = false
  }
})

onBeforeUnmount(() => {
  player.disconnect()
  resizeObserver?.disconnect()
  resizeObserver = null
  if (syncTimer) clearInterval(syncTimer)
  if (toastTimer) clearTimeout(toastTimer)
})
</script>

<template>
  <div
    ref="rootEl"
    class="phone-embed absolute inset-0 overflow-hidden bg-black text-white"
    data-phone-embed
    @contextmenu.capture="onContextMenu"
    @pointerdown="emit('focus')"
    @keydown.stop
  >
    <!-- The stream. Kept mounted while online so the player's element survives
         state flips; everything else is painted over it. -->
    <div
      v-show="view === 'online'"
      :key="phoneId"
      ref="playerEl"
      class="phone-embed-player absolute"
      :style="playerStyle"
    />

    <!-- Online, but the stream is not up yet / not here. -->
    <div
      v-if="view === 'online' && player.state.value !== 'streaming'"
      class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/80 px-4 text-center"
    >
      <template v-if="player.state.value === 'yielded' || player.heldElsewhere.value">
        <UIcon name="i-lucide-monitor-smartphone" class="size-6 text-white/70" />
        <p class="text-xs text-white/80">{{ t('phones.embed.streamingElsewhere') }}</p>
        <button type="button" class="phone-embed-btn" @click="streamHere">{{ t('phones.embed.streamHere') }}</button>
      </template>
      <template v-else-if="player.state.value === 'error'">
        <UIcon name="i-lucide-alert-triangle" class="size-6 text-amber-300" />
        <p class="text-xs text-white/80">{{ player.error.value ? t(`phones.player.errors.${player.error.value.code === 'load-failed' ? 'loadFailed' : player.error.value.code === 'session-failed' ? 'sessionFailed' : player.error.value.code === 'bad-token' ? 'badToken' : player.error.value.code === 'ice-failed' ? 'iceFailed' : player.error.value.code}`) : '' }}</p>
        <button type="button" class="phone-embed-btn" @click="playerEl && player.connect(playerEl)">{{ t('phones.embed.retry') }}</button>
      </template>
      <template v-else-if="!onScreen || paused">
        <UIcon name="i-lucide-smartphone" class="size-6 text-white/60" />
      </template>
      <template v-else>
        <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-white/70" />
        <p class="text-xs text-white/70">{{ player.state.value === 'loading' ? t('phones.embed.loadingPlayer') : t('phones.embed.connecting') }}</p>
      </template>
    </div>

    <!-- Online chip: the number, and the way off. -->
    <div
      v-if="view === 'online'"
      class="phone-embed-chip pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-2"
    >
      <span class="pointer-events-auto rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-medium text-white/80 backdrop-blur">
        {{ phoneTag }}
      </span>
      <button
        type="button"
        class="phone-embed-btn pointer-events-auto"
        :disabled="busy"
        :aria-label="t('phones.embed.powerOff')"
        @click="powerOff"
      >
        <UIcon name="i-lucide-power" class="size-3.5" />
      </button>
    </div>
    <Transition name="phone-toast">
      <div v-if="toast && view === 'online'" class="pointer-events-none absolute inset-x-2 top-2 rounded-lg bg-black/70 px-3 py-2 text-left backdrop-blur">
        <p class="text-[10px] font-semibold text-white/70">{{ t('phones.embed.smsFrom', { from: toast.from_number }) }}</p>
        <p class="truncate text-xs text-white">{{ toast.body }}</p>
      </div>
    </Transition>

    <!-- Everything that is not the stream. -->
    <div
      v-if="view !== 'online'"
      class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center"
    >
      <template v-if="view === 'loading'">
        <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-white/60" />
      </template>

      <template v-else-if="view === 'gone'">
        <UIcon name="i-lucide-smartphone" class="size-6 text-white/50" />
        <p class="text-xs font-medium text-white/80">{{ t('phones.embed.gone') }}</p>
        <p class="text-[11px] text-white/60">{{ t('phones.embed.goneHint') }}</p>
      </template>

      <template v-else-if="view === 'provisioning'">
        <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-white/70" />
        <p class="text-xs font-medium text-white/90">{{ hasNumber ? t('phones.provisioning.title') : t('phones.provisioning.titleDevice') }}</p>
        <ol class="flex flex-col gap-0.5 text-[11px]">
          <li
            v-for="(step, i) in provisioningSteps"
            :key="step"
            class="flex items-center gap-1.5"
            :class="i < provisioningIndex ? 'text-white/50' : i === provisioningIndex ? 'text-white' : 'text-white/30'"
          >
            <UIcon :name="i < provisioningIndex ? 'i-lucide-check' : i === provisioningIndex ? 'i-lucide-loader-circle' : 'i-lucide-circle'" class="size-3" :class="i === provisioningIndex ? 'animate-spin' : ''" />
            {{ t(`phones.provisioning.steps.${step}`) }}
          </li>
        </ol>
      </template>

      <template v-else-if="view === 'off'">
        <UIcon :name="hasNumber ? 'i-lucide-smartphone' : 'i-simple-icons-android'" class="size-7 text-white/60" />
        <p class="text-sm font-semibold text-white">{{ phoneTag }}</p>
        <button type="button" class="phone-embed-btn phone-embed-btn--primary" :disabled="busy" @click="powerOn">
          <UIcon name="i-lucide-power" class="size-3.5" />
          {{ t('phones.embed.powerOn') }}
        </button>
        <p v-if="minuteCredits !== null" class="text-[10px] text-white/50">{{ t('phones.embed.costPerMinute', { credits: minuteCredits.toLocaleString() }) }}</p>
        <p v-if="actionError" class="text-[11px] text-amber-300">{{ actionError }}</p>
      </template>

      <template v-else-if="view === 'starting'">
        <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-white/70" />
        <p class="text-xs text-white/80">{{ t('phones.embed.starting') }}</p>
        <p class="text-[10px] uppercase tracking-wide text-white/40">{{ phone?.instance_state ?? '' }}</p>
      </template>

      <template v-else-if="view === 'saving'">
        <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-white/70" />
        <p class="text-xs text-white/80">{{ t('phones.embed.saving') }}</p>
      </template>

      <template v-else-if="view === 'deleting'">
        <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-white/70" />
        <p class="text-xs text-white/80">{{ t('phones.embed.deleting') }}</p>
      </template>

      <template v-else-if="view === 'suspended'">
        <UIcon name="i-lucide-pause-circle" class="size-6 text-amber-300" />
        <p class="text-xs font-medium text-white">{{ t('phones.embed.suspended.title') }}</p>
        <p class="text-[11px] text-white/60">{{ t('phones.embed.suspended.body') }}</p>
        <button type="button" class="phone-embed-btn phone-embed-btn--primary" @click="topUp">{{ t('phones.embed.suspended.topUp') }}</button>
      </template>

      <template v-else-if="view === 'creditsPaused'">
        <UIcon name="i-lucide-pause-circle" class="size-6 text-amber-300" />
        <p class="text-xs font-medium text-white">{{ t('phones.embed.creditsPaused.title') }}</p>
        <p class="text-[11px] text-white/60">{{ t('phones.embed.creditsPaused.body') }}</p>
        <div class="flex items-center gap-1.5">
          <button type="button" class="phone-embed-btn" @click="topUp">{{ t('phones.embed.suspended.topUp') }}</button>
          <button type="button" class="phone-embed-btn phone-embed-btn--primary" :disabled="busy" @click="powerOn">{{ t('phones.embed.powerOn') }}</button>
        </div>
      </template>

      <template v-else-if="view === 'providerPaused'">
        <UIcon name="i-lucide-alert-triangle" class="size-6 text-amber-300" />
        <p class="text-xs font-medium text-white">{{ t('phones.embed.providerPaused.title') }}</p>
        <p class="text-[11px] text-white/60">{{ t('phones.embed.providerPaused.body') }}</p>
        <button type="button" class="phone-embed-btn phone-embed-btn--primary" :disabled="busy" @click="powerOn">{{ t('phones.embed.powerOn') }}</button>
      </template>

      <template v-else-if="view === 'error'">
        <UIcon name="i-lucide-alert-triangle" class="size-6 text-amber-300" />
        <p class="text-xs font-medium text-white">{{ t('phones.embed.errorTitle') }}</p>
        <p class="max-w-[16rem] text-[11px] text-white/60">{{ errorText }}</p>
        <button type="button" class="phone-embed-btn" :disabled="busy" @click="retry">{{ t('phones.embed.retry') }}</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.phone-embed-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  border-radius: 9999px;
  border: 1px solid rgb(255 255 255 / 0.2);
  background: rgb(255 255 255 / 0.1);
  padding: 0.25rem 0.75rem;
  font-size: 11px;
  font-weight: 500;
  color: #fff;
  transition: background-color 120ms;
}
.phone-embed-btn:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.2);
}
.phone-embed-btn:disabled {
  opacity: 0.5;
  pointer-events: none;
}
.phone-embed-btn--primary {
  background: var(--ui-primary, #3b82f6);
  border-color: transparent;
}
.phone-embed-btn--primary:hover:not(:disabled) {
  background: var(--ui-primary, #3b82f6);
  opacity: 0.9;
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
