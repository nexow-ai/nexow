<script setup lang="ts">
// The visual bot hub — the star of the Build view, styled to match the Agents
// radial. The processor (the bot) sits big and glowing in the CENTER of an orbit;
// its data SOURCE + heartbeat TRIGGER orbit on the left arc and its DELIVERY
// outputs on the right arc, wired with animated connectors that flow INWARD to the
// bot (inputs) and OUTWARD to each wired output. Everything lives in a 0–100 square
// space (SVG viewBox + percentage HTML overlay) inside a `w-full aspect-square`
// box, so it scales with the panel with no JS measurement. Geometry comes from
// app/bots/builder.ts (HUB_LAYOUT + HUB_ORBIT_RADIUS); styling follows the app's
// accent recipe (color-mix in oklch) and honours prefers-reduced-motion.
import {
  HUB_LAYOUT,
  HUB_ORBIT_RADIUS,
  hubEdges,
  isAccountProcessor,
  type BotBuilder,
  type BotNodeId
} from '~/bots/builder'

const props = withDefaults(defineProps<{
  builder: BotBuilder
  selected?: BotNodeId | null
  /** Roomy layout for the full-canvas overlay. */
  expanded?: boolean
}>(), { selected: null, expanded: false })

defineEmits<{ select: [id: BotNodeId] }>()

const { t } = useI18n({ useScope: 'global' })

const posById = Object.fromEntries(HUB_LAYOUT.map((n) => [n.id, n])) as Record<BotNodeId, (typeof HUB_LAYOUT)[number]>

const edges = computed(() =>
  hubEdges(props.builder.delivery).map((e) => ({
    ...e,
    x1: posById[e.from].x,
    y1: posById[e.from].y,
    x2: posById[e.to].x,
    y2: posById[e.to].y
  }))
)

// Orbit nodes (everything but the center bot), carrying an index for the staggered
// fade-in — same trick the Agents radial uses.
const orbitNodes = computed(() =>
  HUB_LAYOUT.filter((n) => n.id !== 'processor').map((n, i) => ({ ...n, index: i }))
)
const center = posById.processor

/** Active nodes glow: source/trigger/processor always; an output only when it's a
 *  wired delivery target. */
function nodeActive(id: BotNodeId): boolean {
  if (id === 'out-notify') return props.builder.delivery.includes('notify')
  if (id === 'out-bus') return props.builder.delivery.includes('bus')
  if (id === 'out-webhook') return props.builder.delivery.includes('webhook')
  if (id === 'out-db') return props.builder.delivery.includes('db')
  return true
}

const nodeLabel: Record<BotNodeId, () => string> = {
  'source': () => t('bots.node.source'),
  'trigger': () => t('bots.node.trigger'),
  'processor': () => t('bots.proc.' + props.builder.processor),
  'out-notify': () => t('bots.node.outNotify'),
  'out-bus': () => t('bots.node.outBus'),
  'out-webhook': () => t('bots.node.outWebhook'),
  'out-db': () => t('bots.node.outDb')
}

/** Tiny value line under a node (source symbol, trigger cadence…). */
function nodeSub(id: BotNodeId): string {
  if (id === 'source') {
    return isAccountProcessor(props.builder.processor)
      ? t('bots.accountSource')
      : `${props.builder.source.symbol ?? '—'} · ${props.builder.source.interval ?? '—'}`
  }
  if (id === 'trigger') {
    return isAccountProcessor(props.builder.processor)
      ? t('bots.eventDriven')
      : `${t('bots.every')} ${props.builder.schedule}`
  }
  // The database + webhook outputs carry a destination worth showing.
  if (id === 'out-db') return props.builder.dbSink?.table ?? ''
  if (id === 'out-webhook') {
    const url = props.builder.webhookSink?.url
    try { return url ? new URL(url).hostname : '' } catch { return '' }
  }
  return ''
}
</script>

<template>
  <div
    class="hub relative mx-auto aspect-square w-full"
    :class="expanded ? 'max-w-[460px]' : 'max-w-[300px]'"
  >
    <!-- Soft accent glow behind the bot. -->
    <div class="hub-backdrop pointer-events-none absolute inset-0" aria-hidden="true" />

    <!-- Orbit ring + connectors (0–100 space, true circle via meet). -->
    <svg
      class="pointer-events-none absolute inset-0 h-full w-full overflow-visible text-primary"
      viewBox="0 0 100 100"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <!-- Dashed orbit guide with a slow marching-ants drift. -->
      <circle
        class="orbit-ring"
        cx="50"
        cy="50"
        :r="HUB_ORBIT_RADIUS"
        fill="none"
        stroke="var(--ui-border)"
        stroke-width="0.3"
        stroke-opacity="0.7"
        stroke-dasharray="1.4 2.6"
      />
      <!-- Connectors: inputs flow node→bot, outputs flow bot→node. -->
      <line
        v-for="e in edges"
        :key="e.id"
        :x1="e.x1"
        :y1="e.y1"
        :x2="e.x2"
        :y2="e.y2"
        stroke="currentColor"
        :stroke-width="e.active ? 1 : 0.7"
        stroke-linecap="round"
        :stroke-opacity="e.active ? 0.6 : 0.16"
        :class="e.active ? 'flow' : ''"
        :stroke-dasharray="e.active ? '2 2.4' : '1.4 3'"
      />
    </svg>

    <!-- Center bot: the big glowing entity (also selectable → processor config). -->
    <button
      type="button"
      class="node center-node group absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2"
      :style="{ left: center.x + '%', top: center.y + '%' }"
      :aria-label="nodeLabel.processor()"
      :aria-pressed="selected === 'processor'"
      @click="$emit('select', 'processor')"
    >
      <span
        class="center-dot flex items-center justify-center rounded-3xl border transition-transform duration-200 group-hover:scale-105"
        :class="[expanded ? 'size-[92px]' : 'size-[62px]', selected === 'processor' ? 'node-dot--sel' : '']"
      >
        <UIcon name="i-lucide-bot" :class="expanded ? 'size-11' : 'size-8'" />
      </span>
      <span class="pointer-events-none absolute left-1/2 top-full mt-1.5 -translate-x-1/2 whitespace-nowrap text-center">
        <span class="block font-semibold text-highlighted" :class="expanded ? 'text-xs' : 'text-[11px]'">{{ nodeLabel.processor() }}</span>
      </span>
    </button>

    <!-- Orbit nodes: source / trigger (in) + delivery outputs. -->
    <button
      v-for="n in orbitNodes"
      :key="n.id"
      type="button"
      class="node group absolute z-10 flex flex-col items-center"
      :style="{ left: n.x + '%', top: n.y + '%', transform: 'translate(-50%,-50%)', animationDelay: n.index * 60 + 'ms' }"
      :aria-label="nodeLabel[n.id]()"
      :aria-pressed="selected === n.id"
      @click="$emit('select', n.id)"
    >
      <span
        class="node-dot flex items-center justify-center rounded-2xl border bg-default transition-transform duration-200 group-hover:scale-110"
        :class="[
          expanded ? 'size-14' : 'size-11',
          nodeActive(n.id) ? 'node-dot--on' : 'border-default text-dimmed',
          selected === n.id ? 'node-dot--sel' : '',
          n.comingSoon ? 'opacity-70' : ''
        ]"
      >
        <UIcon :name="n.icon" :class="expanded ? 'size-6' : 'size-5'" />
      </span>
      <span class="pointer-events-none absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap text-center">
        <span class="block text-[10px] font-semibold leading-tight" :class="nodeActive(n.id) ? 'text-highlighted' : 'text-dimmed'">
          {{ nodeLabel[n.id]() }}
        </span>
        <!-- Detail line (symbol/cadence) only in the roomy overlay — keeps the
             compact panel's orbit labels single-line so they never collide. -->
        <span v-if="expanded && nodeSub(n.id)" class="block max-w-[7.5rem] truncate text-[9px] text-muted">{{ nodeSub(n.id) }}</span>
        <span v-if="n.comingSoon" class="block text-[8px] font-semibold uppercase tracking-wide text-dimmed">{{ t('bots.comingSoon') }}</span>
      </span>
    </button>
  </div>
</template>

<style scoped>
.hub {
  animation: stage-in 0.5s ease both;
}
@keyframes stage-in {
  from { opacity: 0; transform: scale(0.94); }
  to { opacity: 1; transform: none; }
}

.hub-backdrop {
  background: radial-gradient(circle at 50% 50%, color-mix(in oklch, var(--ui-primary) 12%, transparent), transparent 60%);
}

/* Orbit nodes fade in on a per-node stagger (transform stays the inline translate). */
.node {
  animation: node-fade 0.45s ease both;
}
.center-node {
  animation: none;
}
@keyframes node-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}

.node-dot--on {
  border-color: color-mix(in oklch, var(--ui-primary) 55%, transparent);
  color: var(--ui-primary);
  box-shadow:
    0 0 0 2px color-mix(in oklch, var(--ui-primary) 28%, transparent),
    0 8px 20px -12px color-mix(in oklch, var(--ui-primary) 70%, transparent);
}
.node-dot--sel {
  border-color: color-mix(in oklch, var(--ui-primary) 78%, transparent);
  box-shadow:
    0 0 0 3px color-mix(in oklch, var(--ui-primary) 52%, transparent),
    0 10px 24px -8px color-mix(in oklch, var(--ui-primary) 80%, transparent);
}

/* The bot — big, glowing centerpiece (mirrors the Agents center entity). */
.center-dot {
  color: var(--ui-primary);
  border-color: color-mix(in oklch, var(--ui-primary) 50%, var(--ui-border));
  background:
    radial-gradient(circle at 50% 32%, color-mix(in oklch, var(--ui-primary) 26%, transparent), transparent 70%),
    color-mix(in oklch, var(--ui-bg-elevated) 84%, transparent);
  animation: bot-glow 3.2s ease-in-out infinite;
}
@keyframes bot-glow {
  0%, 100% {
    box-shadow:
      0 0 0 4px color-mix(in oklch, var(--ui-primary) 10%, transparent),
      0 10px 30px -12px color-mix(in oklch, var(--ui-primary) 60%, transparent);
  }
  50% {
    box-shadow:
      0 0 0 8px color-mix(in oklch, var(--ui-primary) 16%, transparent),
      0 14px 40px -12px color-mix(in oklch, var(--ui-primary) 78%, transparent);
  }
}

/* Slow orbital drift on the dashed guide ring. */
.orbit-ring {
  animation: orbit-drift 9s linear infinite;
}
@keyframes orbit-drift {
  to { stroke-dashoffset: -100; }
}

/* Data flowing along the active connectors. */
.flow {
  animation: flow 1s linear infinite;
}
@keyframes flow {
  to { stroke-dashoffset: -4.8; }
}

@media (prefers-reduced-motion: reduce) {
  .hub, .node, .center-dot, .orbit-ring, .flow { animation: none !important; }
  .node-dot, .center-dot { transition: none; }
}
</style>
