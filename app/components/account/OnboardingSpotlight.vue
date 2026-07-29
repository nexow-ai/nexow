<script setup lang="ts">
// Act 2 — one stop of the guided tour. Darkens the app, cuts a hole over the real
// element being discussed, and parks the robot beside it with a speech bubble.
//
// The hole is the ring element's own 9999px box-shadow (that shadow IS the
// darkness), so the cutout follows the anchor with a plain CSS transition on
// top/left/width/height. A separate transparent blocker underneath swallows
// clicks — the tour drives the panels itself (useOnboardingStage), so stray
// clicks during the walkthrough would only desynchronise it.
//
// A stop whose anchor isn't on screen (panel button hidden from the strip, rail
// undocked) still narrates: the bubble simply centres and no hole is drawn.

import type { TourStop } from '~/onboarding/script'
import { prefersReducedMotion, typeInto } from '~/onboarding/typewriter'

const props = defineProps<{
  stop: TourStop
  index: number
  total: number
  /** What the robot calls the user (from the interview). */
  name: string
  accent: string | null
}>()

const emit = defineEmits<{ next: [], back: [], skip: [] }>()

const { t } = useI18n({ useScope: 'global' })
const reduced = prefersReducedMotion()

// ---- anchor tracking -----------------------------------------------------

interface Box { top: number, left: number, width: number, height: number, radius: number }

const box = ref<Box | null>(null)
let timers: ReturnType<typeof setTimeout>[] = []

function measure() {
  const el = document.querySelector(props.stop.anchor)
  if (!el) {
    box.value = null
    return
  }
  const r = el.getBoundingClientRect()
  if (!r.width || !r.height) {
    box.value = null
    return
  }
  const radius = Number.parseFloat(getComputedStyle(el).borderRadius) || 8
  box.value = { top: r.top, left: r.left, width: r.width, height: r.height, radius }
}

/** Panels animate open over ~200ms and the header reflows behind them, so a
 *  single measurement at step change lands on a moving target. Re-measure across
 *  the settle window instead of guessing one delay. */
function trackAnchor() {
  clearTimers()
  measure()
  for (const delay of [80, 240, 420, 640]) {
    timers.push(setTimeout(measure, delay))
  }
}

function clearTimers() {
  for (const id of timers) clearTimeout(id)
  timers = []
}

// ---- narration -----------------------------------------------------------

const body = ref('')
const typing = ref(false)
const rushing = ref(false)
let disposed = false

/** The chosen answer on stops that ask something back. */
const picked = ref<string | null>(null)

const robotState = computed(() => {
  if (typing.value) return 'talking'
  if (picked.value) return 'happy'
  return box.value ? 'pointing' : 'idle'
})

/** Point toward the spotlight: the robot lives in the bubble, so compare centres. */
const pointDir = computed<'left' | 'right'>(() => {
  const b = box.value
  const p = place.value
  if (!b) return 'right'
  return b.left + b.width / 2 >= p.left + bubbleSize.width / 2 ? 'right' : 'left'
})

async function narrate() {
  body.value = ''
  picked.value = null
  typing.value = true
  await typeInto(
    t(`account.onboarding.tour.${props.stop.id}.body`, { name: props.name }),
    (partial) => { body.value = partial },
    { speed: reduced ? 0 : 16, rushed: () => rushing.value, disposed: () => disposed }
  )
  if (disposed) return
  typing.value = false
}

/** The robot reacts to what the user picked, then Next unlocks. */
async function pick(choice: string) {
  picked.value = choice
  typing.value = true
  await typeInto(
    t(`account.onboarding.tour.${props.stop.id}.replies.${choice}`, { name: props.name }),
    (partial) => { body.value = partial },
    { speed: reduced ? 0 : 16, rushed: () => rushing.value, disposed: () => disposed }
  )
  if (disposed) return
  typing.value = false
}

function rush() {
  if (!typing.value) return
  rushing.value = true
  nextTick(() => { rushing.value = false })
}

// ---- bubble placement ----------------------------------------------------

const bubbleEl = ref<HTMLElement | null>(null)
const bubbleSize = reactive({ width: 340, height: 240 })
const viewport = reactive({ w: 1280, h: 800 })

const GAP = 18
const EDGE = 14
/** The robot straddles the bubble's top edge (see .tour-robot's negative margin),
 *  so the bubble must keep this much clear above it or the robot gets guillotined
 *  by the viewport — which is exactly what happens on header-button stops, where
 *  the anchor sits ~14px from the top. */
const ROBOT_OVERHANG = 62

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v))
}

/** Fixed left/top for the bubble, preferring the stop's side and falling back to
 *  a viewport-clamped position when that side has no room. */
const place = computed<{ left: number, top: number }>(() => {
  const { width: bw, height: bh } = bubbleSize
  const topLimit = EDGE + ROBOT_OVERHANG
  const b = box.value
  if (!b) {
    return { left: (viewport.w - bw) / 2, top: Math.max(topLimit, (viewport.h - bh) / 2) }
  }

  const cx = b.left + b.width / 2
  const cy = b.top + b.height / 2
  let left: number
  let top: number

  switch (props.stop.side) {
    case 'left':
      left = b.left - GAP - bw
      top = cy - bh / 2
      break
    case 'right':
      left = b.left + b.width + GAP
      top = cy - bh / 2
      break
    case 'top':
      left = cx - bw / 2
      top = b.top - GAP - bh
      break
    default:
      left = cx - bw / 2
      top = b.top + b.height + GAP
  }

  // If the preferred side overflows, flip to the opposite one before clamping —
  // a clamped bubble that covers its own spotlight helps nobody.
  if (left < EDGE && props.stop.side === 'left') left = b.left + b.width + GAP
  if (left + bw > viewport.w - EDGE && props.stop.side === 'right') left = b.left - GAP - bw
  if (top < EDGE && props.stop.side === 'top') top = b.top + b.height + GAP
  if (top + bh > viewport.h - EDGE && props.stop.side === 'bottom') top = b.top - GAP - bh

  return {
    left: clamp(left, EDGE, Math.max(EDGE, viewport.w - bw - EDGE)),
    top: clamp(top, topLimit, Math.max(topLimit, viewport.h - bh - EDGE))
  }
})

const holeStyle = computed(() => {
  const b = box.value
  if (!b) return { opacity: '0' }
  const pad = 6
  return {
    top: `${b.top - pad}px`,
    left: `${b.left - pad}px`,
    width: `${b.width + pad * 2}px`,
    height: `${b.height + pad * 2}px`,
    borderRadius: `${b.radius + pad}px`
  }
})

// ---- lifecycle -----------------------------------------------------------

let ro: ResizeObserver | null = null

function syncViewport() {
  viewport.w = window.innerWidth
  viewport.h = window.innerHeight
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.preventDefault(); emit('skip') }
  else if (e.key === 'ArrowRight') { e.preventDefault(); emit('next') }
  else if (e.key === 'ArrowLeft' && props.index > 0) { e.preventDefault(); emit('back') }
}

onMounted(() => {
  syncViewport()
  trackAnchor()
  void narrate()

  window.addEventListener('resize', syncViewport, { passive: true })
  window.addEventListener('resize', trackAnchor, { passive: true })
  window.addEventListener('scroll', measure, { passive: true, capture: true })
  window.addEventListener('keydown', onKey)

  if (bubbleEl.value && typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(([entry]) => {
      if (!entry) return
      bubbleSize.width = entry.contentRect.width
      bubbleSize.height = entry.contentRect.height
    })
    ro.observe(bubbleEl.value)
  }
})

onBeforeUnmount(() => {
  disposed = true
  clearTimers()
  ro?.disconnect()
  window.removeEventListener('resize', syncViewport)
  window.removeEventListener('resize', trackAnchor)
  window.removeEventListener('scroll', measure, { capture: true })
  window.removeEventListener('keydown', onKey)
})

// Each stop re-anchors and re-narrates.
watch(() => props.stop.id, () => {
  trackAnchor()
  void narrate()
})

const isLast = computed(() => props.index === props.total - 1)
/** Stops that ask something hold Next until the user answers. */
const awaitingAnswer = computed(() => !!props.stop.ask && !picked.value)
</script>

<template>
  <Teleport to="body">
    <div class="tour" :style="accent ? { '--a': accent } : undefined">
      <!-- Swallows clicks so the tour stays in sync with what it opened. -->
      <div class="tour-blocker" />

      <!-- The darkness is this element's shadow; the element itself is the hole. -->
      <div class="tour-hole" :style="holeStyle" />
      <div v-if="box" class="tour-ring" :style="holeStyle" />

      <aside
        ref="bubbleEl"
        class="tour-bubble"
        :style="{ left: `${place.left}px`, top: `${place.top}px` }"
        role="dialog"
        :aria-label="t(`account.onboarding.tour.${stop.id}.title`)"
        @click="rush"
      >
        <div class="tour-robot">
          <AccountOnboardingRobot :state="robotState" :dir="pointDir" :accent="accent" :size="92" />
        </div>

        <header class="tour-head">
          <span class="tour-icon" aria-hidden="true"><UIcon :name="stop.icon" class="size-4" /></span>
          <h3 class="tour-title">{{ t(`account.onboarding.tour.${stop.id}.title`) }}</h3>
        </header>

        <p class="tour-body">
          {{ body }}<span v-if="typing" class="tour-caret" aria-hidden="true" />
        </p>

        <!-- Stops that hand the mic back. -->
        <div v-if="stop.ask && !picked" class="tour-choices">
          <button
            v-for="choice in stop.ask"
            :key="choice"
            type="button"
            class="tour-chip"
            :disabled="typing"
            @click.stop="pick(choice)"
          >
            {{ t(`account.onboarding.tour.${stop.id}.choices.${choice}`) }}
          </button>
        </div>

        <footer class="tour-foot">
          <div class="tour-dots" :aria-label="t('account.onboarding.stepLabel', { n: index + 1, total })">
            <span
              v-for="i in total"
              :key="i"
              class="tour-dot"
              :class="{ 'tour-dot--on': i - 1 === index }"
            />
          </div>

          <div class="tour-actions">
            <button type="button" class="tour-text-btn" @click.stop="emit('skip')">
              {{ t('account.onboarding.skip') }}
            </button>
            <UButton
              v-if="index > 0"
              color="neutral"
              variant="soft"
              size="xs"
              icon="i-lucide-arrow-left"
              class="rounded-lg"
              :aria-label="t('account.onboarding.back')"
              @click.stop="emit('back')"
            />
            <UButton
              color="primary"
              size="xs"
              class="rounded-lg font-medium"
              :trailing-icon="isLast ? 'i-lucide-sparkles' : 'i-lucide-arrow-right'"
              :disabled="awaitingAnswer"
              @click.stop="emit('next')"
            >
              {{ isLast ? t('account.onboarding.tour.finish') : t('account.onboarding.next') }}
            </UButton>
          </div>
        </footer>
      </aside>
    </div>
  </Teleport>
</template>

<style scoped>
.tour {
  --a: var(--ui-primary);
  position: fixed;
  inset: 0;
  z-index: 200;
  pointer-events: none;
}

.tour-blocker {
  position: absolute;
  inset: 0;
  pointer-events: auto;
}

/* The 9999px spread paints everything outside this box; the box is the hole. */
.tour-hole {
  position: fixed;
  box-shadow: 0 0 0 9999px rgb(4 6 12 / 62%);
  transition:
    top 0.42s cubic-bezier(0.2, 0.7, 0.2, 1),
    left 0.42s cubic-bezier(0.2, 0.7, 0.2, 1),
    width 0.42s cubic-bezier(0.2, 0.7, 0.2, 1),
    height 0.42s cubic-bezier(0.2, 0.7, 0.2, 1),
    border-radius 0.42s ease,
    opacity 0.3s ease;
}

/* A separate accent ring so the highlight reads even on a dark panel. */
.tour-ring {
  position: fixed;
  border: 2px solid var(--a);
  box-shadow:
    0 0 0 1px color-mix(in oklch, var(--a) 40%, transparent),
    0 0 26px color-mix(in oklch, var(--a) 55%, transparent);
  transition: inherit;
  animation: tour-pulse 2.2s ease-in-out infinite;
}

.tour-bubble {
  position: fixed;
  width: min(22rem, calc(100vw - 2rem));
  padding: 16px 16px 12px;
  border: 1px solid color-mix(in oklch, var(--a) 32%, transparent);
  border-radius: 18px;
  background: color-mix(in oklch, var(--ui-bg) 88%, #05070d);
  backdrop-filter: blur(12px);
  box-shadow:
    0 30px 70px -30px rgb(0 0 0 / 75%),
    inset 0 0 70px -34px color-mix(in oklch, var(--a) 60%, transparent);
  pointer-events: auto;
  cursor: default;
  transition:
    left 0.42s cubic-bezier(0.2, 0.7, 0.2, 1),
    top 0.42s cubic-bezier(0.2, 0.7, 0.2, 1);
}

.tour-robot {
  display: flex;
  justify-content: center;
  margin-top: -58px;
  margin-bottom: 2px;
  pointer-events: none;
}

.tour-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.tour-icon {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 9px;
  color: var(--a);
  background: color-mix(in oklch, var(--a) 14%, transparent);
  border: 1px solid color-mix(in oklch, var(--a) 30%, transparent);
}

.tour-title {
  font-size: 0.96rem;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--ui-text-highlighted);
}

.tour-body {
  min-height: 4.2rem;
  font-size: 0.82rem;
  line-height: 1.6;
  color: var(--ui-text-muted);
  text-wrap: pretty;
}

.tour-caret {
  display: inline-block;
  width: 7px;
  height: 0.95em;
  translate: 2px 2px;
  background: var(--a);
  animation: tour-blink 1s steps(1) infinite;
}

.tour-choices {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 10px;
}

.tour-chip {
  padding: 4px 11px;
  border: 1px solid color-mix(in oklch, var(--a) 32%, transparent);
  border-radius: 9999px;
  background: color-mix(in oklch, var(--a) 8%, transparent);
  font-size: 0.74rem;
  color: var(--ui-text-highlighted);
  cursor: pointer;
  transition: background 0.16s, transform 0.16s;
}
.tour-chip:hover:not(:disabled) {
  background: color-mix(in oklch, var(--a) 20%, transparent);
  transform: translateY(-1px);
}
.tour-chip:disabled { opacity: 0.5; cursor: default; }
.tour-chip:focus-visible { outline: 2px solid var(--a); outline-offset: 2px; }

.tour-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 14px;
  padding-top: 10px;
  border-top: 1px solid var(--ui-border);
}

.tour-dots { display: flex; gap: 5px; }

.tour-dot {
  width: 5px;
  height: 5px;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-text-dimmed) 45%, transparent);
  transition: background 0.2s, transform 0.2s;
}
.tour-dot--on { background: var(--a); transform: scale(1.4); }

.tour-actions { display: flex; align-items: center; gap: 6px; }

.tour-text-btn {
  padding-right: 4px;
  border: none;
  background: transparent;
  font-size: 0.72rem;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.2s;
}
.tour-text-btn:hover { color: var(--ui-text-highlighted); }
.tour-text-btn:focus-visible { outline: 2px solid var(--a); outline-offset: 2px; }

@keyframes tour-pulse {
  0%, 100% { box-shadow: 0 0 0 1px color-mix(in oklch, var(--a) 40%, transparent), 0 0 22px color-mix(in oklch, var(--a) 45%, transparent); }
  50% { box-shadow: 0 0 0 1px color-mix(in oklch, var(--a) 60%, transparent), 0 0 34px color-mix(in oklch, var(--a) 70%, transparent); }
}

@keyframes tour-blink {
  0%, 50% { opacity: 1; }
  50.01%, 100% { opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .tour-hole,
  .tour-ring,
  .tour-bubble { transition: none; }
  .tour-ring { animation: none; }
  .tour-caret { animation: none; opacity: 1; }
  .tour-chip:hover:not(:disabled) { transform: none; }
}
</style>
