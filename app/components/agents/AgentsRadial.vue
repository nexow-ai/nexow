<script setup lang="ts">
// The centerpiece: a big central agent "entity" with the Core 6 harness pieces
// orbiting it. A configured (enabled) harness lights up — a thin ring on its node
// plus a thin straight line back to the center. Fully responsive: everything is
// placed in a 0–100 square space (SVG viewBox + percentage HTML overlay) inside a
// `w-full aspect-square` box, so it scales with the panel with no JS measurement.
// Geometry is the pure harnessPositions() util; styling follows the app's accent
// recipe (inline `--a` + color-mix in oklch) and honours prefers-reduced-motion.
import { HARNESSES, isHarnessConfigured, type Agent, type HarnessKey } from '~/agents/contract'
import { harnessPositions, RADIAL_RADIUS } from '~/agents/radial'

const props = withDefaults(defineProps<{
  agent: Agent
  /** The harness whose config drawer is open (gets a stronger ring). */
  selected?: HarnessKey | null
  /** Decorative, non-interactive (empty-state hero). */
  preview?: boolean
}>(), { selected: null, preview: false })

defineEmits<{ select: [key: HarnessKey] }>()

const { t } = useI18n({ useScope: 'global' })

// Six fixed positions; recompute the enabled/selected flags reactively per agent.
const points = harnessPositions(HARNESSES.length)
const nodes = computed(() =>
  HARNESSES.map((h, i) => ({
    key: h.key,
    icon: h.icon,
    index: i,
    x: points[i]!.x,
    y: points[i]!.y,
    enabled: isHarnessConfigured(props.agent.spec.harness[h.key]),
    selected: props.selected === h.key
  }))
)
const enabledNodes = computed(() => nodes.value.filter((n) => n.enabled))
</script>

<template>
  <div class="radial-stage relative mx-auto aspect-square w-full max-w-[300px]" :style="{ '--a': agent.accent }">
    <!-- Connector lines + orbit guide (0–100 space, scales 1:1 with the square). -->
    <svg
      class="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      viewBox="0 0 100 100"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <circle
        cx="50"
        cy="50"
        :r="RADIAL_RADIUS"
        fill="none"
        stroke="var(--ui-border)"
        stroke-width="0.3"
        stroke-opacity="0.7"
        stroke-dasharray="1.4 2.6"
      />
      <line
        v-for="n in enabledNodes"
        :key="n.key"
        class="radial-line"
        x1="50"
        y1="50"
        :x2="n.x"
        :y2="n.y"
        :stroke="agent.accent"
        stroke-width="0.7"
        stroke-linecap="round"
        stroke-opacity="0.5"
      />
    </svg>

    <!-- Central entity. -->
    <div class="center-entity absolute left-1/2 top-1/2 flex size-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-2xl">
      <UIcon :name="agent.icon" class="size-7" />
    </div>

    <!-- Harness nodes. -->
    <button
      v-for="n in nodes"
      :key="n.key"
      type="button"
      class="node group absolute z-10"
      :style="{ left: n.x + '%', top: n.y + '%', transform: 'translate(-50%,-50%)', animationDelay: n.index * 55 + 'ms' }"
      :disabled="preview"
      :aria-label="t('agents.harness.' + n.key)"
      :aria-pressed="n.enabled"
      @click="$emit('select', n.key)"
    >
      <span
        class="node-dot flex size-11 items-center justify-center rounded-full border bg-default transition-transform duration-200"
        :class="[
          n.enabled ? 'node-dot--on' : 'border-default text-dimmed',
          n.selected ? 'node-dot--sel' : '',
          preview ? '' : 'group-hover:scale-110'
        ]"
      >
        <UIcon :name="n.icon" class="size-5" />
      </span>
      <span
        class="pointer-events-none absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap text-[9px] font-medium"
        :class="n.enabled ? 'text-highlighted' : 'text-dimmed'"
      >
        {{ t('agents.harness.' + n.key) }}
      </span>
    </button>
  </div>
</template>

<style scoped>
.radial-stage {
  animation: stage-in 0.5s ease both;
}
@keyframes stage-in {
  from { opacity: 0; transform: scale(0.92); }
  to { opacity: 1; transform: none; }
}

/* Node wrapper: staggered opacity fade only (transform stays the inline translate). */
.node {
  animation: node-fade 0.45s ease both;
}
@keyframes node-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}

.node-dot--on {
  border-color: color-mix(in oklch, var(--a) 55%, transparent);
  color: var(--a);
  box-shadow:
    0 0 0 2px color-mix(in oklch, var(--a) 40%, transparent),
    0 8px 20px -10px color-mix(in oklch, var(--a) 70%, transparent);
}
.node-dot--sel {
  border-color: color-mix(in oklch, var(--a) 70%, transparent);
  box-shadow:
    0 0 0 3px color-mix(in oklch, var(--a) 62%, transparent),
    0 10px 24px -8px color-mix(in oklch, var(--a) 80%, transparent);
}

.center-entity {
  color: var(--a);
  border: 1px solid color-mix(in oklch, var(--a) 40%, var(--ui-border));
  background:
    radial-gradient(circle at 50% 32%, color-mix(in oklch, var(--a) 22%, transparent), transparent 70%),
    color-mix(in oklch, var(--ui-bg-elevated) 82%, transparent);
  animation: entity-glow 3.2s ease-in-out infinite;
}
@keyframes entity-glow {
  0%, 100% {
    box-shadow:
      0 0 0 4px color-mix(in oklch, var(--a) 8%, transparent),
      0 10px 30px -12px color-mix(in oklch, var(--a) 55%, transparent);
  }
  50% {
    box-shadow:
      0 0 0 7px color-mix(in oklch, var(--a) 13%, transparent),
      0 14px 38px -12px color-mix(in oklch, var(--a) 72%, transparent);
  }
}

/* Data flowing inward along the connector. */
.radial-line {
  stroke-dasharray: 2 2.4;
  animation: dash-flow 1.1s linear infinite;
}
@keyframes dash-flow {
  to { stroke-dashoffset: -4.4; }
}

@media (prefers-reduced-motion: reduce) {
  .radial-stage,
  .node,
  .center-entity,
  .radial-line {
    animation: none !important;
  }
  .node-dot {
    transition: none;
  }
}
</style>
