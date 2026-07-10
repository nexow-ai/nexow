<script setup lang="ts">
// One bot rendered as a living "organism" in the constellation. Its POSITION comes
// from the pure layout (app/bots/constellation.ts, keyed by age so it never moves);
// everything expressive here is driven by live state:
//   • aura colour  = health (ok green / error red / idle primary / paused dim)
//   • pulse speed  = its heartbeat cadence (fast schedule → quick pulse)
//   • glyph        = its processor kind
// Sized as a % of the canvas so it scales responsively (no JS measurement), trimmed
// slightly with depth (ringT) for parallax, and honouring prefers-reduced-motion.
import type { BotRow } from '~/composables/bots/useBots'
import type { BotSpec } from '~/bots/contract'
import { scheduleToMs } from '~/bots/contract'
import { PROCESSOR_ICON } from '~/bots/builder'
import { pulseDurationMs, type ConstellationPoint } from '~/bots/constellation'

const props = defineProps<{
  bot: BotRow
  point: ConstellationPoint
  /** Fleet-size scale factor (1 = full); shrinks large fleets so nodes don't collide. */
  scale: number
  selected: boolean
  /** True for a beat right after this bot runs — emits a one-shot ripple. */
  pinged?: boolean
}>()
defineEmits<{ select: [] }>()

const spec = computed(() => props.bot.spec as unknown as BotSpec | null)
const icon = computed(() => (spec.value ? PROCESSOR_ICON[spec.value.processor] : null) ?? 'i-lucide-bot')

type Health = 'ok' | 'error' | 'paused' | 'idle'
const health = computed<Health>(() => {
  if (!props.bot.enabled) return 'paused'
  if (props.bot.last_status === 'error') return 'error'
  if (props.bot.last_status === 'ok') return 'ok'
  return 'idle'
})
/** Enabled bots have a heartbeat and so pulse; paused ones sit still. */
const alive = computed(() => props.bot.enabled)

const aura = computed(() => {
  switch (health.value) {
    case 'ok': return 'var(--ui-success)'
    case 'error': return 'var(--ui-error)'
    case 'idle': return 'var(--ui-primary)'
    default: return 'var(--ui-text-dimmed)'
  }
})

// Node width as a % of the (square) canvas, shrunk by the fleet scale and a touch by
// depth so outer nodes recede.
const widthPct = computed(() => 9 * props.scale * (1 - props.point.ringT * 0.16))
const pulseMs = computed(() => pulseDurationMs(scheduleToMs(props.bot.schedule)))
</script>

<template>
  <button
    type="button"
    class="node group absolute z-10 flex flex-col items-center"
    :class="`is-${health}`"
    :style="{
      left: point.x + '%',
      top: point.y + '%',
      width: widthPct + '%',
      transform: 'translate(-50%, -50%)',
      animationDelay: point.index * 35 + 'ms',
      '--aura': aura
    }"
    :aria-label="bot.title"
    :aria-pressed="selected"
    @click="$emit('select')"
  >
    <span
      class="node-dot relative flex aspect-square w-full items-center justify-center rounded-full border transition-transform duration-200 group-hover:scale-110"
      :class="[alive ? 'is-alive' : '', selected ? 'is-selected' : '']"
      :style="{ animationDuration: pulseMs + 'ms' }"
    >
      <span v-if="pinged" class="ripple" aria-hidden="true" />
      <UIcon :name="icon" class="size-[52%]" />
    </span>
    <span
      class="node-label pointer-events-none absolute left-1/2 top-full mt-1 w-[9rem] -translate-x-1/2 truncate text-center text-[10px] font-medium leading-tight text-highlighted transition-opacity duration-150"
      :class="selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'"
    >
      {{ bot.title }}
    </span>
  </button>
</template>

<style scoped>
/* Staggered fade-in; transform stays the inline translate (so we animate opacity
   only, never clobbering position). */
.node {
  animation: node-fade 0.5s ease both;
  /* Smooth the rare reflow when a bot is removed and inner indices repack. */
  transition: left 0.4s ease, top 0.4s ease, width 0.3s ease;
}
@keyframes node-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}

.node-dot {
  color: var(--aura);
  border-color: color-mix(in oklch, var(--aura) 48%, var(--ui-border));
  background:
    radial-gradient(circle at 50% 34%, color-mix(in oklch, var(--aura) 24%, transparent), transparent 70%),
    color-mix(in oklch, var(--ui-bg-elevated) 82%, transparent);
  box-shadow:
    0 0 0 1px color-mix(in oklch, var(--aura) 24%, transparent),
    0 6px 18px -12px color-mix(in oklch, var(--aura) 55%, transparent);
}

/* Paused bots recede — no pulse, dimmed. */
.is-paused .node-dot {
  opacity: 0.5;
}

/* The heartbeat: a breathing aura, its speed set inline from the bot's cadence. */
.node-dot.is-alive {
  animation-name: organism-pulse;
  animation-timing-function: ease-in-out;
  animation-iteration-count: infinite;
}
@keyframes organism-pulse {
  0%, 100% {
    box-shadow:
      0 0 0 1px color-mix(in oklch, var(--aura) 30%, transparent),
      0 0 10px -2px color-mix(in oklch, var(--aura) 40%, transparent);
  }
  50% {
    box-shadow:
      0 0 0 3px color-mix(in oklch, var(--aura) 22%, transparent),
      0 0 24px 0 color-mix(in oklch, var(--aura) 60%, transparent);
  }
}

.node-dot.is-selected {
  border-color: color-mix(in oklch, var(--aura) 82%, transparent);
  box-shadow:
    0 0 0 3px color-mix(in oklch, var(--aura) 45%, transparent),
    0 0 28px -2px color-mix(in oklch, var(--aura) 72%, transparent);
}

/* One-shot ripple the moment the bot runs — a visible "it just fired". */
.ripple {
  position: absolute;
  inset: -1px;
  border-radius: 9999px;
  border: 1.5px solid var(--aura);
  animation: ripple 1.1s ease-out forwards;
}
@keyframes ripple {
  from { opacity: 0.7; transform: scale(1); }
  to { opacity: 0; transform: scale(2.4); }
}

@media (prefers-reduced-motion: reduce) {
  .node, .node-dot, .ripple { animation: none !important; }
  .node-dot { transition: none; }
  .ripple { display: none; }
}
</style>
