<script setup lang="ts">
// Kwami's face while the Kwami tab isn't on screen: a small floating orb that breathes
// with the voice, says what Kwami heard, is saying, or is doing, and keeps the session's
// controls one tap away. Hands-free control means panels open and close under the
// conversation (opening Settings closes the Copilot on a phone, or with the panel
// switcher on) — the session lives on, and this is where it shows.
//
// A CSS orb, not a second WebGL context. Draggable; its spot is kept on this device.
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'

const { t } = useI18n({ useScope: 'global' })
const voice = useKwamiVoice()
const { openKwami } = useKwamiPanel()
const { voiceListening, voicePending } = useOrderConfirm()

const POS_KEY = 'nexow-kwami-orb-pos'
/** Fractions of the viewport for the orb's bottom-right anchor. */
const pos = ref<{ x: number, y: number }>({ x: 0.97, y: 0.86 })
onMounted(() => {
  try {
    const raw = JSON.parse(localStorage.getItem(POS_KEY) ?? 'null') as { x?: number, y?: number } | null
    if (raw && Number.isFinite(raw.x) && Number.isFinite(raw.y)) pos.value = { x: clamp01(raw.x!), y: clamp01(raw.y!) }
  } catch {
    /* default spot */
  }
})

function clamp01(v: number) {
  return Math.min(0.99, Math.max(0.05, v))
}

const style = computed(() => ({
  right: `${((1 - pos.value.x) * 100).toFixed(2)}vw`,
  bottom: `${((1 - pos.value.y) * 100).toFixed(2)}vh`
}))

let drag: { id: number, moved: boolean } | null = null
function onPointerDown(e: PointerEvent) {
  if ((e.target as HTMLElement).closest('button')) return
  drag = { id: e.pointerId, moved: false }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function onPointerMove(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return
  drag.moved = true
  pos.value = { x: clamp01((e.clientX + 28) / window.innerWidth), y: clamp01((e.clientY + 28) / window.innerHeight) }
}
function onPointerUp(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return
  if (drag.moved) {
    try {
      localStorage.setItem(POS_KEY, JSON.stringify(pos.value))
    } catch {
      /* the spot just isn't remembered */
    }
  }
  drag = null
}

const orbScale = computed(() => ({ transform: `scale(${(1 + voice.level.value * 0.55).toFixed(3)})` }))

/** The step the Copilot is on right now (a running tool), as its short title. */
const step = computed(() => {
  const evs = voice.followedEvents.value
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i]!
    if (e.type === 'tool' && e.status === 'running') return e.title
  }
  return ''
})

const listeningForYes = computed(() => voiceListening.value && !!voicePending.value)

const caption = computed(() => {
  const s = voice.state.value
  if (s.speaking && voice.saying.value) return voice.saying.value
  if (listeningForYes.value) return t('kwami.voice.listeningChip')
  if (step.value) return t('kwami.voice.orb.working', { step: step.value })
  return voice.heard.value || t(`kwami.voice.phase.${voice.phase.value}`)
})

const ring = computed(() => {
  const s = voice.state.value
  if (s.muted) return 'ring-warning/70'
  if (s.speaking) return 'ring-primary'
  if (s.ear === 'hearing') return 'ring-success/80'
  if (s.turn !== 'idle') return 'ring-info/70'
  return 'ring-primary/40'
})
</script>

<template>
  <div
    class="kwami-orb-shell fixed z-[75] flex max-w-[min(22rem,calc(100vw-2rem))] touch-none select-none items-center gap-2 rounded-full bg-default/90 py-1.5 pl-1.5 pr-2 shadow-lg ring-1 ring-default backdrop-blur"
    :style="style"
    role="status"
    :aria-label="t('kwami.voice.orb.label')"
    :title="t('kwami.voice.orb.drag')"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
  >
    <button
      type="button"
      class="relative grid size-10 shrink-0 cursor-pointer place-items-center rounded-full ring-2 transition-colors focus:outline-none focus-visible:ring-primary"
      :class="ring"
      :aria-label="t('kwami.voice.orb.open')"
      @click="openKwami()"
    >
      <span class="kwami-orb-core absolute size-6 rounded-full bg-primary/75" :style="orbScale" aria-hidden="true" />
      <UIcon :name="listeningForYes ? 'i-lucide-shield-question' : 'i-lucide-audio-lines'" class="relative size-4 text-white" />
    </button>

    <p class="min-w-0 flex-1 truncate text-xs text-highlighted" aria-live="polite">
      {{ caption }}
    </p>

    <UButton
      :icon="voice.state.value.muted ? 'i-lucide-mic-off' : 'i-lucide-mic'"
      :color="voice.state.value.muted ? 'warning' : 'neutral'"
      variant="ghost"
      size="xs"
      square
      :aria-label="voice.state.value.muted ? t('kwami.voice.unmute') : t('kwami.voice.mute')"
      @click="voice.setMuted(!voice.state.value.muted)"
    />
    <UButton
      icon="i-lucide-square"
      color="neutral"
      variant="ghost"
      size="xs"
      square
      :disabled="!voice.state.value.speaking && voice.state.value.turn === 'idle'"
      :aria-label="t('kwami.voice.interrupt')"
      @click="voice.interrupt()"
    />
    <UButton
      icon="i-lucide-phone-off"
      color="error"
      variant="soft"
      size="xs"
      square
      :aria-label="t('kwami.voice.orb.end')"
      @click="voice.end()"
    />
  </div>
</template>

<style scoped>
.kwami-orb-core {
  transition: transform 90ms linear;
  box-shadow: 0 0 14px color-mix(in oklab, var(--ui-primary) 65%, transparent);
}
@media (prefers-reduced-motion: reduce) {
  .kwami-orb-core {
    transition: none;
  }
}
</style>
