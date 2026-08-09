<script setup lang="ts">
// The clicked LINK travelling into the widget it becomes.
//
// It starts as nothing but the link's own text — same font, same colour, same
// underline, over the link's own rect (see FlyTextStyle). No border, no fill, no
// chip: a control materialising over the text reads as "a button appeared", and
// what should read is "this link is going to the canvas". The panel only forms on
// the way there, fading up under the text as the rect expands, so the box seems
// to grow out of the link rather than replace it.
//
// Three phases, 140 / 420 / 160. The house ARRIVE_MS is 720 too, but spent
// differently: a rect morph reads as slow past ~450ms because the size change
// itself carries the perception of travel, so the budget goes into a visible
// commit at the start and a cross-fade at the end instead of a longer glide.
//
//   commit  — a pixel-identical copy fades in exactly over the real link (which
//             stays in the transcript), so the first frame changes nothing. This
//             is also where the create/layout wait happens.
//   morph   — link rect → destination rect, panel fading up, text peeling off.
//   handoff — holds at the destination and fades out while the real box fades in.
//
// Animating left/top/width/height is not compositor-accelerated, and that is a
// deliberate trade. The aspect ratio changes ~9:1 → ~1.4:1, so a transform-only
// FLIP needs a non-uniform scale with a counter-scaled inner layer — and because
// 1/lerp(a,b,t) ≠ lerp(1/a,1/b,t), the inner content visibly breathes mid-flight.
// Radius and shadow would need their own non-composited tracks anyway. Both
// existing flyers already animate layout properties; this one is just bigger, so
// the paint is kept cheap (flat fill, one shadow, no backdrop-filter, no blur) and
// nothing inside is allowed to reflow during the morph.
import {
  useSiteFly,
  PREROLL_MS,
  MORPH_MS,
  HANDOFF_MS,
  FOCUS_MS,
  type SiteFlyRequest
} from '~/composables/motion/useSiteFly'
import { EASE_STANDARD, type FlyRect } from '~/utils/motion/flight'

const { request, waitForDestination, complete, clearRequest } = useSiteFly()
const { t } = useI18n()

const flyer = ref<HTMLElement | null>(null)
const linkLayer = ref<HTMLElement | null>(null)
const panelLayer = ref<HTMLElement | null>(null)
const cardLayer = ref<HTMLElement | null>(null)

/** The link's own paint, when the click came from our DOM and could be measured.
 *  The fallback is our small link type — the best guess for text inside a widget's
 *  sandbox, which is another document entirely. */
const linkStyle = computed(() => {
  const s = request.value?.text
  if (!s) return undefined
  return {
    font: s.font,
    color: s.color,
    ...(s.letterSpacing ? { letterSpacing: s.letterSpacing } : {}),
    ...(s.textDecorationLine ? { textDecorationLine: s.textDecorationLine } : {}),
    ...(s.textShadow ? { textShadow: s.textShadow } : {})
  }
})

/** Bezier for the lift + shadow, riding on top of the rect track's house curve. */
const EASE_LIFT = 'cubic-bezier(0.33, 0, 0.67, 1)'

async function settled(anim: Animation | null): Promise<void> {
  if (!anim) return
  try {
    await anim.finished
  } catch {
    // Cancelled (a newer flight, or the element went away). Fall through — every
    // exit path still has to complete() so the destination box is revealed.
  }
}

function animate(el: HTMLElement | null, frames: Keyframe[], options: KeyframeAnimationOptions): Animation | null {
  if (!el || typeof el.animate !== 'function') return null
  return el.animate(frames, options)
}

/** Fade the twin in over the original, at rest. No scale, no offset: the copy is
 *  pixel-identical, so a still frame here is indistinguishable from no flyer at
 *  all — the motion starts when it LEAVES, which is the whole illusion. */
function commitFrames(from: FlyRect): Keyframe[] {
  const rect = { left: `${from.x}px`, top: `${from.y}px`, width: `${from.w}px`, height: `${from.h}px` }
  return [
    { ...rect, transform: 'translate3d(0,0,0)', opacity: 0 },
    { ...rect, transform: 'translate3d(0,0,0)', opacity: 1 }
  ]
}

function morphFrames(from: FlyRect, to: FlyRect, radius: number): Keyframe[] {
  // One call, mixed offsets. WAAPI builds property-specific keyframe lists and
  // each property uses the easing of its OWN preceding keyframe — so the rect
  // track (present only at 0 and 1) gets one clean house curve end to end, while
  // the lift and shadow ride a separate three-point curve on top of it. The
  // shadow stays on the ROOT (the inner panel's would be clipped by `contain`)
  // and starts fully transparent — bare text casts nothing.
  return [
    {
      offset: 0,
      easing: EASE_STANDARD,
      left: `${from.x}px`, top: `${from.y}px`, width: `${from.w}px`, height: `${from.h}px`,
      borderRadius: '6px',
      transform: 'translate3d(0,0,0)',
      boxShadow: '0 0 0 0 rgb(0 0 0 / 0)'
    },
    {
      offset: 0.5,
      easing: EASE_LIFT,
      // A shallow lift, not GhostFly's 60px lob: text becoming a panel should not
      // be tossed, and a longer path would force a longer duration.
      transform: 'translate3d(0,-14px,0)',
      boxShadow: '0 32px 72px -26px rgb(0 0 0 / 0.5)'
    },
    {
      offset: 1,
      left: `${to.x}px`, top: `${to.y}px`, width: `${to.w}px`, height: `${to.h}px`,
      borderRadius: `${radius}px`,
      transform: 'translate3d(0,0,0)',
      boxShadow: '0 18px 44px -20px rgb(0 0 0 / 0.45)'
    }
  ]
}

/** The box forming under the text as it travels: nothing at all while it is still
 *  link-sized, full surface by the time the rect is box-sized. */
function panelFrames(): Keyframe[] {
  return [
    { offset: 0, opacity: 0 },
    { offset: 0.35, opacity: 0.4 },
    { offset: 1, opacity: 1 }
  ]
}

/** The dedupe bounce: same path, no lift, and the panel never forms — the text
 *  just travels to the box that already exists and dissolves into it. */
function focusFrames(from: FlyRect, to: FlyRect, radius: number): Keyframe[] {
  return [
    { left: `${from.x}px`, top: `${from.y}px`, width: `${from.w}px`, height: `${from.h}px`, borderRadius: '6px', opacity: 1 },
    { left: `${to.x}px`, top: `${to.y}px`, width: `${to.w}px`, height: `${to.h}px`, borderRadius: `${radius}px`, opacity: 0 }
  ]
}

async function run(req: SiteFlyRequest): Promise<void> {
  await nextTick()
  const el = flyer.value
  if (!el) {
    complete(req.id)
    clearRequest()
    return
  }

  const commit = animate(el, commitFrames(req.from), {
    duration: PREROLL_MS, easing: EASE_STANDARD, fill: 'forwards'
  })

  // The destination lands during (or shortly after) the commit phase.
  const dest = await waitForDestination(req.id)
  await settled(commit)

  // A newer flight replaced us while we waited.
  if (request.value?.id !== req.id) {
    complete(req.id)
    return
  }

  if (!dest) {
    await settled(animate(el, [{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: EASE_STANDARD, fill: 'forwards' }))
    complete(req.id)
    clearRequest()
    return
  }

  if (req.mode === 'focus') {
    await settled(animate(el, focusFrames(req.from, dest.to, dest.radius), {
      duration: FOCUS_MS, easing: EASE_STANDARD, fill: 'forwards'
    }))
    complete(req.id)
    clearRequest()
    return
  }

  const morph = animate(el, morphFrames(req.from, dest.to, dest.radius), {
    duration: MORPH_MS, fill: 'forwards'
  })
  // Three tracks, one clock. Separate elements, so separate animations — started
  // in the same tick as the morph so they stay in step: the panel fades UP under
  // the text, the text peels off once there is a surface to leave behind, and the
  // header arrives last, already at something like its final size.
  animate(panelLayer.value, panelFrames(), { duration: MORPH_MS, easing: EASE_STANDARD, fill: 'forwards' })
  animate(linkLayer.value, [
    { opacity: 1, transform: 'translateY(0)' },
    { opacity: 0, transform: 'translateY(-6px)', offset: 0.45 },
    { opacity: 0, transform: 'translateY(-6px)' }
  ], { duration: MORPH_MS, easing: EASE_STANDARD, fill: 'forwards' })
  animate(cardLayer.value, [
    { opacity: 0 },
    { opacity: 0, offset: 0.55 },
    { opacity: 1 }
  ], { duration: MORPH_MS, easing: EASE_STANDARD, fill: 'forwards' })
  await settled(morph)

  // Reveal the real box FIRST, then fade out over it: the two overlap rather than
  // swap, so there is never a frame showing neither (or both).
  complete(req.id)
  await settled(animate(el, [{ opacity: 1 }, { opacity: 0 }], {
    duration: HANDOFF_MS, easing: EASE_STANDARD, fill: 'forwards'
  }))
  clearRequest()
}

watch(() => request.value?.id, (id) => {
  if (id && request.value) void run(request.value)
})

onBeforeUnmount(() => {
  const id = request.value?.id
  if (id) complete(id)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="request"
      ref="flyer"
      class="site-launch-fly pointer-events-none fixed z-[200] overflow-hidden"
      role="status"
      aria-live="polite"
      :aria-label="t('widget.site.flyLabel', { host: request.host })"
      :style="{
        left: `${request.from.x}px`,
        top: `${request.from.y}px`,
        width: `${request.from.w}px`,
        height: `${request.from.h}px`,
        borderRadius: '6px'
      }"
    >
      <!-- The box, growing out of the link. Invisible until the rect is big
           enough to read as one, and laid out like the widget it hands off to. -->
      <div
        ref="panelLayer"
        class="absolute inset-0 border border-primary/40 bg-elevated opacity-0"
        style="border-radius: inherit"
      >
        <div ref="cardLayer" class="flex items-center gap-2 overflow-hidden px-3 py-2 opacity-0">
          <img
            v-if="request.iconUrl"
            :src="request.iconUrl"
            alt=""
            class="size-4 flex-none rounded"
            @error="($event.target as HTMLImageElement).style.display = 'none'"
          >
          <UIcon v-else name="i-lucide-globe" class="size-4 flex-none text-dimmed" />
          <span class="truncate text-xs text-muted">{{ request.host }}</span>
        </div>
      </div>

      <!-- t=0: the link itself — the real one's own type where we could measure
           it, ours where we couldn't. Nothing behind it, so this frame is the
           transcript exactly as it was. -->
      <div
        ref="linkLayer"
        class="absolute inset-0 flex items-center overflow-hidden"
        :class="linkStyle ? '' : 'text-xs font-medium text-primary underline'"
        :style="linkStyle"
      >
        <span class="truncate">{{ request.label || request.host }}</span>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.site-launch-fly {
  /* One fixed, out-of-flow element with a cheap paint: `contain` keeps the
     non-composited size animation from dirtying anything outside it. */
  contain: layout paint;
  will-change: left, top, width, height, transform, opacity;
  /* Nothing inside may reflow mid-morph — text re-wrapping is the one thing that
     would look broken, and it is entirely avoidable. */
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  /* Belt and braces only — useSiteLaunch never launches a flight under reduced
     motion, because here the flyer IS the feedback rather than decoration. */
  .site-launch-fly {
    display: none;
  }
}
</style>
