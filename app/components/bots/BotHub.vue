<script setup lang="ts">
// The visual bot hub: the processor (the bot) centered, its data SOURCE and
// TRIGGER feeding in from the left, and its DELIVERY outputs on the right, wired
// with animated connectors that flow inward to the bot and outward to the active
// output. Pure presentation — geometry + edge activation come from app/bots/builder.ts;
// the panel owns the working draft and opens a config drawer for the selected node.
// Connectors use a non-uniform viewBox + non-scaling-stroke so a line's endpoints
// track the percentage-positioned HTML nodes while the stroke stays crisp.
import {
  HUB_LAYOUT,
  hubEdges,
  isAccountProcessor,
  type BotBuilder,
  type BotNodeId
} from '~/bots/builder'

const props = withDefaults(defineProps<{
  builder: BotBuilder
  selected?: BotNodeId | null
}>(), { selected: null })

defineEmits<{ select: [id: BotNodeId] }>()

const { t } = useI18n()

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

/** Active nodes glow: source/trigger/processor always; an output only when it's the
 *  chosen delivery. */
function nodeActive(id: BotNodeId): boolean {
  if (id === 'out-notify') return props.builder.delivery === 'notify'
  if (id === 'out-bus') return props.builder.delivery === 'bus'
  if (id === 'out-db') return false
  return true
}

const nodeLabel: Record<BotNodeId, () => string> = {
  'source': () => t('bots.node.source'),
  'trigger': () => t('bots.node.trigger'),
  'processor': () => t('bots.proc.' + props.builder.processor),
  'out-notify': () => t('bots.node.outNotify'),
  'out-bus': () => t('bots.node.outBus'),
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
  return ''
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _summary = sourceSummary // kept for parity with list rows; referenced in panel
</script>

<template>
  <div class="hub relative w-full select-none" style="aspect-ratio: 7 / 5">
    <!-- Connectors (flow inward to the bot, outward to the active output). -->
    <svg
      class="pointer-events-none absolute inset-0 h-full w-full text-primary"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line
        v-for="e in edges"
        :key="e.id"
        :x1="e.x1"
        :y1="e.y1"
        :x2="e.x2"
        :y2="e.y2"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        vector-effect="non-scaling-stroke"
        :stroke-opacity="e.active ? 0.55 : 0.14"
        :class="e.active ? 'flow' : ''"
        :stroke-dasharray="e.active ? '3 3' : '2 4'"
      />
    </svg>

    <!-- Nodes -->
    <button
      v-for="n in HUB_LAYOUT"
      :key="n.id"
      type="button"
      class="node group absolute flex flex-col items-center"
      :style="{ left: n.x + '%', top: n.y + '%', transform: 'translate(-50%,-50%)' }"
      :aria-label="nodeLabel[n.id]()"
      :aria-pressed="selected === n.id"
      @click="$emit('select', n.id)"
    >
      <span
        class="node-dot flex items-center justify-center rounded-2xl border bg-default transition-transform duration-200 group-hover:scale-105"
        :class="[
          n.id === 'processor' ? 'size-16' : 'size-11',
          nodeActive(n.id) ? 'node-dot--on' : 'border-default text-dimmed',
          selected === n.id ? 'node-dot--sel' : '',
          n.comingSoon ? 'opacity-70' : ''
        ]"
      >
        <UIcon :name="n.icon" :class="n.id === 'processor' ? 'size-8' : 'size-5'" />
      </span>
      <span
        class="absolute left-1/2 -translate-x-1/2 whitespace-nowrap text-center"
        :class="n.id === 'processor' ? 'top-full mt-1.5' : 'top-full mt-1'"
      >
        <span class="block text-[10px] font-semibold" :class="nodeActive(n.id) ? 'text-highlighted' : 'text-dimmed'">
          {{ nodeLabel[n.id]() }}
        </span>
        <span v-if="nodeSub(n.id)" class="block max-w-[7rem] truncate text-[9px] text-muted">{{ nodeSub(n.id) }}</span>
        <span v-if="n.comingSoon" class="block text-[8px] font-semibold uppercase tracking-wide text-dimmed">{{ t('bots.comingSoon') }}</span>
      </span>
    </button>
  </div>
</template>

<style scoped>
.node-dot--on {
  border-color: color-mix(in oklch, var(--ui-primary) 55%, transparent);
  color: var(--ui-primary);
  box-shadow:
    0 0 0 2px color-mix(in oklch, var(--ui-primary) 30%, transparent),
    0 8px 20px -12px color-mix(in oklch, var(--ui-primary) 70%, transparent);
}
.node-dot--sel {
  border-color: color-mix(in oklch, var(--ui-primary) 75%, transparent);
  box-shadow:
    0 0 0 3px color-mix(in oklch, var(--ui-primary) 55%, transparent),
    0 10px 24px -8px color-mix(in oklch, var(--ui-primary) 80%, transparent);
}
.flow {
  animation: flow 1s linear infinite;
}
@keyframes flow {
  to { stroke-dashoffset: -6; }
}
@media (prefers-reduced-motion: reduce) {
  .flow { animation: none; }
  .node-dot { transition: none; }
}
</style>
