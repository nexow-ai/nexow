<script setup lang="ts">
// The Links tab's header: an animated, decorative radial map of everything this
// widget is currently wired to (other widgets, connections, bots, agents), reusing
// the exact SVG technique BotHub.vue / AgentsRadial.vue use for their hub visuals —
// a 0–100 viewBox + percentage HTML overlay so it scales with no JS measurement,
// dashed orbit ring, dashed "flowing" connector lines, staggered node fade-in. Unlike
// those two (a fixed slot count), the node count here varies with how many links +
// attachments this widget has, so positions come from the pure, N-agnostic
// harnessPositions() rather than a hand-placed layout.
//
// Purely decorative (aria-hidden) — the "My wiring" list below is the actual,
// accessible control surface for enabling/disabling/removing anything shown here.
// With nothing wired yet, three faint example nodes stand in so the picture still
// explains the idea instead of rendering an empty square.
import { computed } from 'vue'
import { harnessPositions, RADIAL_RADIUS } from '~/agents/radial'
import type { LinksRadialKind, LinksRadialNode } from './radialTypes'

const props = withDefaults(
  defineProps<{
    centerIcon?: string
    nodes: LinksRadialNode[]
  }>(),
  { centerIcon: 'i-lucide-box' }
)

const KIND_ICON: Record<LinksRadialKind, string> = {
  widget: 'i-lucide-layout-dashboard',
  connection: 'i-lucide-plug',
  bot: 'i-lucide-bot',
  agent: 'i-lucide-brain-circuit'
}

const PLACEHOLDER_NODES: LinksRadialNode[] = [
  { id: '__ph-widget', kind: 'widget', label: '' },
  { id: '__ph-connection', kind: 'connection', label: '' },
  { id: '__ph-bot', kind: 'bot', label: '' }
]

const isPlaceholder = computed(() => props.nodes.length === 0)
const displayNodes = computed(() => (props.nodes.length ? props.nodes : PLACEHOLDER_NODES))

function colorFor(node: LinksRadialNode): string {
  if (node.kind === 'agent' && node.accent) return node.accent
  switch (node.kind) {
    case 'connection': return 'var(--ui-info)'
    case 'bot': return 'var(--ui-warning)'
    case 'agent': return 'var(--ui-secondary)'
    default: return 'var(--ui-primary)'
  }
}

const points = computed(() => harnessPositions(displayNodes.value.length))
const nodesWithPosition = computed(() =>
  displayNodes.value.map((n, i) => ({
    ...n,
    x: points.value[i]!.x,
    y: points.value[i]!.y,
    index: i,
    color: colorFor(n)
  }))
)
</script>

<template>
  <div class="links-radial relative mx-auto aspect-square w-full max-w-[10.5rem]" aria-hidden="true">
    <svg
      class="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      viewBox="0 0 100 100"
      preserveAspectRatio="xMidYMid meet"
    >
      <circle
        cx="50"
        cy="50"
        :r="RADIAL_RADIUS"
        fill="none"
        stroke="var(--ui-border)"
        stroke-width="0.4"
        stroke-opacity="0.6"
        stroke-dasharray="1.4 2.8"
        class="orbit-ring"
      />
      <line
        v-for="n in nodesWithPosition"
        :key="n.id"
        class="flow-line"
        x1="50"
        y1="50"
        :x2="n.x"
        :y2="n.y"
        :stroke="n.color"
        stroke-width="0.8"
        stroke-linecap="round"
        :stroke-opacity="isPlaceholder ? 0.18 : 0.5"
      />
    </svg>

    <div class="center-dot absolute left-1/2 top-1/2 flex size-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-2xl">
      <UIcon :name="centerIcon" class="size-5" />
    </div>

    <div
      v-for="n in nodesWithPosition"
      :key="n.id"
      class="node absolute flex flex-col items-center"
      :class="{ 'node--placeholder': isPlaceholder }"
      :style="{ left: n.x + '%', top: n.y + '%', transform: 'translate(-50%,-50%)', animationDelay: n.index * 60 + 'ms' }"
    >
      <span
        class="node-dot flex size-7 items-center justify-center rounded-full border bg-default"
        :style="isPlaceholder ? {} : { borderColor: `color-mix(in oklch, ${n.color} 55%, transparent)`, color: n.color }"
      >
        <UIcon :name="n.icon || KIND_ICON[n.kind]" class="size-3.5" />
      </span>
    </div>
  </div>
</template>

<style scoped>
.links-radial {
  animation: radial-in 0.5s ease both;
}
@keyframes radial-in {
  from { opacity: 0; transform: scale(0.94); }
  to { opacity: 1; transform: none; }
}

.orbit-ring {
  animation: orbit-drift 9s linear infinite;
}
@keyframes orbit-drift {
  to { stroke-dashoffset: -100; }
}

.flow-line {
  stroke-dasharray: 2 2.6;
  animation: flow-dash 1.1s linear infinite;
}
@keyframes flow-dash {
  to { stroke-dashoffset: -4.6; }
}

.center-dot {
  color: var(--ui-primary);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 45%, var(--ui-border));
  background:
    radial-gradient(circle at 50% 32%, color-mix(in oklch, var(--ui-primary) 24%, transparent), transparent 70%),
    color-mix(in oklch, var(--ui-bg-elevated) 84%, transparent);
  animation: center-glow 3.2s ease-in-out infinite;
}
@keyframes center-glow {
  0%, 100% {
    box-shadow:
      0 0 0 3px color-mix(in oklch, var(--ui-primary) 9%, transparent),
      0 8px 22px -10px color-mix(in oklch, var(--ui-primary) 55%, transparent);
  }
  50% {
    box-shadow:
      0 0 0 6px color-mix(in oklch, var(--ui-primary) 14%, transparent),
      0 10px 28px -10px color-mix(in oklch, var(--ui-primary) 70%, transparent);
  }
}

.node {
  animation: node-fade 0.45s ease both;
}
@keyframes node-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}

.node--placeholder {
  opacity: 0.4;
}

@media (prefers-reduced-motion: reduce) {
  .links-radial,
  .orbit-ring,
  .flow-line,
  .center-dot,
  .node {
    animation: none !important;
  }
}
</style>
