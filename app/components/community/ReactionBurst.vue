<script setup lang="ts">
// The emoji layer over a post — a feed card, a mosaic tile, a reel, the post modal.
//
//  - Someone ELSE reacts / likes / comments (the `community:live` stream): their
//    emoji rises from the action bar with a slight sway and fades, so everyone
//    looking at the post sees it happen.
//  - The viewer taps (a LOCAL burst via useCommunityLive().burst): a bigger
//    flourish — the emoji pops, then a handful of copies radiate out.
//
// Cheap by construction: listens only while the post is actually on screen
// (useInViewport also says "hidden" for a closed, zero-width panel and a background
// tab), shares one global budget so a busy feed can't make the whole panel fizz,
// and caps its own particles — overflow collapses into a "+N" badge. Reduced motion
// fades in place.
import { useInViewport } from '~/composables/ui-chrome/useInViewport'
import { useCommunityLive, type LocalBurst } from '~/composables/community/useCommunityLive'
import { createAnimationGate, type LiveEvent } from '~/utils/community/liveActivity'

const props = withDefaults(defineProps<{
  postId: string
  /** Where particles start: the action bar (bottom-left), the centre, or a
   *  right-hand rail (reels). */
  origin?: 'bar' | 'center' | 'rail'
  /** Scales particle size (tiles are small, reels are big). */
  scale?: 'sm' | 'md' | 'lg'
  /** Comments float a speech bubble too (off on tiny tiles). */
  showComments?: boolean
}>(), {
  origin: 'bar',
  scale: 'md',
  showComments: true
})

interface Particle {
  id: number
  emoji: string
  kind: 'float' | 'burst' | 'pop'
  style: Record<string, string>
}

const MAX_PARTICLES = 14
const MAX_REMOTE_FLOATS = 8
/** How far a remote float climbs, by layer size (a tile, a card, a reel). */
const RISE_SCALE = { sm: 0.55, md: 1, lg: 2 } as const

const root = ref<HTMLElement | null>(null)
const visible = useInViewport(root)
const live = useCommunityLive()
const auth = useAuth()

const particles = ref<Particle[]>([])
const overflow = ref(0)
let seq = 0
let overflowTimer: ReturnType<typeof setTimeout> | null = null

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min)
}

function originPoint(override?: 'center'): { x: number, y: number } {
  // Percent of the layer box.
  if (override === 'center' || props.origin === 'center') return { x: rand(46, 54), y: rand(46, 54) }
  // Beside the reels action pill (it sits at the right edge), not behind it.
  if (props.origin === 'rail') return { x: rand(64, 78), y: rand(62, 74) }
  return { x: rand(8, 34), y: rand(78, 92) }
}

function add(particle: Omit<Particle, 'id'>, ttl: number) {
  if (particles.value.length >= MAX_PARTICLES) return
  const id = ++seq
  particles.value = [...particles.value, { ...particle, id }]
  setTimeout(() => {
    particles.value = particles.value.filter((p) => p.id !== id)
  }, ttl)
}

function bumpOverflow() {
  overflow.value += 1
  if (overflowTimer) clearTimeout(overflowTimer)
  overflowTimer = setTimeout(() => {
    overflow.value = 0
    overflowTimer = null
  }, 1600)
}

function float(emoji: string) {
  const floating = particles.value.filter((p) => p.kind === 'float').length
  if (floating >= MAX_REMOTE_FLOATS) {
    bumpOverflow()
    return
  }
  const { x, y } = originPoint()
  add({
    emoji,
    kind: 'float',
    style: {
      'left': `${x}%`,
      'top': `${y}%`,
      // Pixels, not %: a percentage inside translate() is the particle's own ~22px
      // box, which left remote emoji hovering just above the bar.
      '--rise': `${Math.round(rand(80, 130) * RISE_SCALE[props.scale])}px`,
      '--sway': `${rand(-18, 18)}px`,
      '--rot': `${rand(-16, 16)}deg`,
      '--dur': `${rand(1500, 2100)}ms`
    }
  }, 2200)
}

function burst(emoji: string, at?: 'center') {
  const { x, y } = originPoint(at)
  add({
    emoji,
    kind: 'pop',
    style: { left: `${x}%`, top: `${y}%` }
  }, 700)
  const copies = props.scale === 'sm' ? 5 : 7
  for (let i = 0; i < copies; i++) {
    // Fan upwards: -160°..-20°, so nothing sprays down into the text.
    const angle = (-160 + (140 / (copies - 1)) * i + rand(-8, 8)) * (Math.PI / 180)
    const distance = rand(38, 78) * (props.scale === 'lg' ? 1.5 : props.scale === 'sm' ? 0.7 : 1)
    add({
      emoji,
      kind: 'burst',
      style: {
        'left': `${x}%`,
        'top': `${y}%`,
        '--dx': `${Math.cos(angle) * distance}px`,
        '--dy': `${Math.sin(angle) * distance}px`,
        '--rot': `${rand(-40, 40)}deg`,
        '--s': `${rand(0.7, 1.25).toFixed(2)}`,
        '--delay': `${Math.round(rand(0, 90))}ms`
      }
    }, 1000)
  }
}

// One budget shared by every burst layer on the page.
const gate = sharedGate()

// The post itself lights up for a beat in the colour of what happened — a rose rim
// for a like, amber for a reaction, sky for a comment — so activity reads at a
// glance even where an emoji is small (a mosaic tile). Keyed to restart.
type GlowTone = 'like' | 'react' | 'comment' | 'self'
const glow = ref<{ key: number, tone: GlowTone } | null>(null)
let glowTimer: ReturnType<typeof setTimeout> | null = null
function flash(tone: GlowTone) {
  glow.value = { key: (glow.value?.key ?? 0) + 1, tone }
  if (glowTimer) clearTimeout(glowTimer)
  glowTimer = setTimeout(() => {
    glow.value = null
    glowTimer = null
  }, 1300)
}

function onRemote(event: LiveEvent) {
  // The viewer's own echo — the local burst already played. Muted = an actor the
  // viewer blocked: their counts still land, their emoji don't.
  if (event.muted || event.actorId === auth.userId.value) return
  let emoji: string | null = null
  if (event.type === 'react' && event.emoji) emoji = event.emoji
  else if (event.type === 'like') emoji = '❤️'
  else if (event.type === 'comment' && props.showComments) emoji = '💬'
  if (!emoji) return
  if (!gate(props.postId)) {
    bumpOverflow()
    return
  }
  float(emoji)
  flash(event.type === 'like' ? 'like' : event.type === 'comment' ? 'comment' : 'react')
}

function onLocal(local: LocalBurst) {
  burst(local.emoji, local.at === 'center' ? 'center' : undefined)
  flash('self')
}

let offRemote: (() => void) | null = null
let offLocal: (() => void) | null = null

function detach() {
  offRemote?.()
  offRemote = null
  offLocal?.()
  offLocal = null
}

watch(
  () => [visible.value, props.postId] as const,
  ([isVisible, postId]) => {
    detach()
    if (!isVisible || !postId) return
    offRemote = live.onActivity(postId, onRemote)
    offLocal = live.onBurst(postId, onLocal)
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  detach()
  if (overflowTimer) clearTimeout(overflowTimer)
  if (glowTimer) clearTimeout(glowTimer)
})
</script>

<script lang="ts">
let shared: ((postId: string, now?: number) => boolean) | null = null
function sharedGate() {
  shared = shared ?? createAnimationGate({ perPostPerSec: 3, globalPerSec: 10 })
  return shared
}
</script>

<template>
  <div
    ref="root"
    class="reaction-burst pointer-events-none absolute inset-0 z-10 select-none rounded-[inherit]"
    :class="[`is-${scale}`, `burst-from-${origin}`]"
    aria-hidden="true"
  >
    <span v-if="glow" :key="glow.key" class="reaction-glow" :class="`tone-${glow.tone}`" />
    <span
      v-for="p in particles"
      :key="p.id"
      class="reaction-particle"
      :class="`is-${p.kind}`"
      :style="p.style"
    >{{ p.emoji }}</span>
    <Transition name="burst-overflow">
      <span v-if="overflow > 0" class="reaction-overflow">+{{ overflow }}</span>
    </Transition>
  </div>
</template>

<style scoped>
.reaction-burst {
  overflow: visible;
  contain: layout style;
}

.reaction-glow {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  /* Inset, so a tile's overflow:hidden can't clip it. */
  box-shadow:
    inset 0 0 0 2px var(--glow),
    inset 0 0 32px -4px color-mix(in oklch, var(--glow) 55%, transparent);
  opacity: 0;
  animation: reaction-glow 1.2s cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

.reaction-glow.tone-like {
  --glow: oklch(0.68 0.21 15);
}

.reaction-glow.tone-react {
  --glow: oklch(0.8 0.16 75);
}

.reaction-glow.tone-comment {
  --glow: oklch(0.72 0.14 230);
}

.reaction-glow.tone-self {
  --glow: var(--ui-primary);
}

@keyframes reaction-glow {
  0% {
    opacity: 0;
  }
  18% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}

.reaction-particle {
  position: absolute;
  line-height: 1;
  font-size: 1.35rem;
  will-change: transform, opacity;
  transform: translate(-50%, -50%);
  filter: drop-shadow(0 2px 4px rgb(0 0 0 / 0.18));
}

.is-sm .reaction-particle {
  font-size: 1rem;
}

.is-lg .reaction-particle {
  font-size: 2rem;
}

.reaction-particle.is-float {
  animation: reaction-float var(--dur, 1.8s) cubic-bezier(0.25, 0.8, 0.4, 1) forwards;
}

.reaction-particle.is-burst {
  opacity: 0;
  animation: reaction-burst 900ms cubic-bezier(0.15, 0.9, 0.3, 1) var(--delay, 0ms) forwards;
}

.reaction-particle.is-pop {
  font-size: 2.1rem;
  animation: reaction-pop 650ms cubic-bezier(0.2, 1.7, 0.36, 1) forwards;
}

.is-sm .reaction-particle.is-pop {
  font-size: 1.5rem;
}

.is-lg .reaction-particle.is-pop {
  font-size: 3rem;
}

.reaction-overflow {
  position: absolute;
  bottom: 0.5rem;
  left: 0.75rem;
  border-radius: 9999px;
  padding: 0.05rem 0.45rem;
  font-size: 0.7rem;
  font-weight: 600;
  color: var(--ui-text-highlighted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 85%, transparent);
  box-shadow: 0 1px 6px rgb(0 0 0 / 0.15);
}

/* On a reel the bottom-left is the caption: sit beside the action pill instead. */
.burst-from-rail .reaction-overflow {
  left: auto;
  right: 3.75rem;
  bottom: 42%;
}

.burst-overflow-enter-active,
.burst-overflow-leave-active {
  transition: opacity 160ms ease, transform 160ms ease;
}

.burst-overflow-enter-from,
.burst-overflow-leave-to {
  opacity: 0;
  transform: translateY(4px);
}

@keyframes reaction-float {
  0% {
    opacity: 0;
    transform: translate(-50%, -50%) scale(0.5) rotate(0deg);
  }
  12% {
    opacity: 1;
    transform: translate(-50%, -60%) scale(1.1) rotate(calc(var(--rot) * 0.3));
  }
  /* Fully visible for most of the climb, then a quick fade: with only the end
     keyframe carrying opacity, the ease-out curve had it mostly gone by mid-flight. */
  50% {
    opacity: 1;
    transform: translate(calc(-50% + var(--sway)), calc(-50% - var(--rise) * 0.5)) scale(1) rotate(var(--rot));
  }
  72% {
    opacity: 1;
  }
  100% {
    opacity: 0;
    transform: translate(calc(-50% - var(--sway) * 0.6), calc(-50% - var(--rise))) scale(0.85) rotate(calc(var(--rot) * -0.5));
  }
}

@keyframes reaction-burst {
  0% {
    opacity: 0;
    transform: translate(-50%, -50%) scale(0.3) rotate(0deg);
  }
  15% {
    opacity: 1;
  }
  100% {
    opacity: 0;
    transform: translate(calc(-50% + var(--dx)), calc(-50% + var(--dy))) scale(var(--s, 1)) rotate(var(--rot));
  }
}

@keyframes reaction-pop {
  0% {
    opacity: 0;
    transform: translate(-50%, -50%) scale(0.2);
  }
  35% {
    opacity: 1;
    transform: translate(-50%, -50%) scale(1.35);
  }
  70% {
    opacity: 1;
    transform: translate(-50%, -50%) scale(0.95);
  }
  100% {
    opacity: 0;
    transform: translate(-50%, -80%) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .reaction-particle.is-float,
  .reaction-particle.is-burst,
  .reaction-particle.is-pop {
    animation: reaction-fade 900ms ease forwards;
  }

  .reaction-particle.is-burst {
    display: none;
  }

  @keyframes reaction-fade {
    0%,
    100% {
      opacity: 0;
      transform: translate(-50%, -50%);
    }
    30%,
    70% {
      opacity: 1;
      transform: translate(-50%, -50%);
    }
  }
}
</style>
