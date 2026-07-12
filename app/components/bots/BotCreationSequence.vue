<script setup lang="ts">
// Dynamic sequence diagram for bot creation — shows the pipeline being wired in
// real time as the user configures nodes, generates with AI, or saves. Styled to
// match the reference UML sequence: colored participant headers, vertical
// lifelines, numbered steps, solid request arrows, dashed response arrows, and
// activation bars on active participants. Geometry from app/bots/creationSequence.ts.
import {
  deriveCreationSteps,
  sequenceLayout,
  type CreationPhase,
  type SeqParticipantId
} from '~/bots/creationSequence'
import type { BotBuilder, BotNodeId } from '~/bots/builder'

const props = withDefaults(defineProps<{
  builder: BotBuilder
  visitedNodes?: readonly BotNodeId[]
  phase?: CreationPhase
  generating?: boolean
  aiPhase?: 'thinking' | 'writing' | null
  saving?: boolean
  saveError?: string
  genError?: string
  editing?: boolean
  expanded?: boolean
}>(), {
  visitedNodes: () => [],
  phase: 'configuring',
  generating: false,
  aiPhase: null,
  saving: false,
  saveError: '',
  genError: '',
  editing: false,
  expanded: false
})

const { t } = useI18n()

const steps = computed(() =>
  deriveCreationSteps({
    builder: props.builder,
    phase: props.phase,
    visitedNodes: props.visitedNodes,
    generating: props.generating,
    aiPhase: props.aiPhase,
    saving: props.saving,
    saveError: props.saveError,
    genError: props.genError,
    editing: props.editing
  })
)

const layout = computed(() => sequenceLayout(steps.value))

const participantLabel: Record<SeqParticipantId, () => string> = {
  user: () => t('bots.seq.user'),
  source: () => t('bots.seq.source'),
  trigger: () => t('bots.seq.trigger'),
  processor: () => t('bots.seq.processor'),
  delivery: () => t('bots.seq.delivery'),
  ai: () => t('bots.seq.ai'),
  cloud: () => t('bots.seq.cloud')
}

function stepLabel(s: (typeof layout.value.steps)[number]): string {
  const params = s.labelParams ?? {}
  const translated = Object.fromEntries(
    Object.entries(params).map(([k, v]) => {
      if (k === 'processor') return [k, t('bots.proc.' + v)]
      if (k === 'outputs') {
        const parts = v.split(', ').map((d) => (d === 'notify' ? t('bots.node.outNotify') : t('bots.node.outBus')))
        return [k, parts.join(' + ')]
      }
      return [k, v]
    })
  )
  return t('bots.seq.' + s.labelKey, translated)
}

/** Activation bars: thick white segments on lifelines for active/done steps. */
const activations = computed(() => {
  const byId = new Map<SeqParticipantId, { y1: number; y2: number; status: string }>()
  for (const s of layout.value.steps) {
    if (s.status === 'pending') continue
    const ids: SeqParticipantId[] = [s.from]
    if (s.to) ids.push(s.to)
    for (const id of ids) {
      const cur = byId.get(id)
      const y = s.y
      if (!cur) byId.set(id, { y1: y - 3, y2: y + 3, status: s.status })
      else {
        cur.y1 = Math.min(cur.y1, y - 3)
        cur.y2 = Math.max(cur.y2, y + 3)
        if (s.status === 'active') cur.status = 'active'
        else if (s.status === 'error') cur.status = 'error'
      }
    }
  }
  return [...byId.entries()].map(([id, v]) => ({ id, ...v, x: layout.value.xById[id] }))
})

const viewHeight = computed(() => Math.max(layout.value.height, props.expanded ? 72 : 58))
</script>

<template>
  <div
    class="seq relative w-full overflow-hidden rounded-xl border border-default bg-[#0a0a0c]"
    :class="expanded ? 'min-h-[320px]' : 'min-h-[220px]'"
    role="img"
    :aria-label="t('bots.seq.ariaLabel')"
  >
    <svg
      class="block h-auto w-full"
      viewBox="0 0 100 100"
      preserveAspectRatio="xMidYMin meet"
      :style="{ height: viewHeight + 'px' }"
      aria-hidden="true"
    >
      <defs>
        <marker id="seq-arrow" markerWidth="4" markerHeight="4" refX="3.5" refY="2" orient="auto">
          <path d="M0,0 L4,2 L0,4 Z" fill="currentColor" />
        </marker>
      </defs>

      <!-- Participant headers -->
      <g v-for="p in layout.participants" :key="p.id">
        <rect
          :x="layout.xById[p.id] - (expanded ? 9 : 7)"
          y="1.5"
          :width="expanded ? 18 : 14"
          :height="expanded ? 7 : 6"
          :rx="2"
          :fill="p.color"
          opacity="0.92"
        />
        <text
          :x="layout.xById[p.id]"
          :y="expanded ? 6.2 : 5.4"
          text-anchor="middle"
          :font-size="expanded ? 2.6 : 2.2"
          font-weight="600"
          fill="#0a0a0c"
          font-family="ui-sans-serif, system-ui, sans-serif"
        >
          {{ participantLabel[p.id]() }}
        </text>
        <!-- Lifeline -->
        <line
          :x1="layout.xById[p.id]"
          :y1="expanded ? 9 : 8"
          :x2="layout.xById[p.id]"
          :y2="layout.height - 1"
          :stroke="p.color"
          stroke-width="0.25"
          stroke-opacity="0.55"
        />
      </g>

      <!-- Activation bars -->
      <rect
        v-for="a in activations"
        :key="'act-' + a.id"
        :x="a.x - 0.7"
        :y="a.y1"
        width="1.4"
        :height="a.y2 - a.y1"
        :fill="a.status === 'error' ? 'var(--ui-error)' : '#f5f5f5'"
        :opacity="a.status === 'active' ? 0.95 : 0.55"
        rx="0.3"
        class="activation"
        :class="{ 'activation--live': a.status === 'active' }"
      />

      <!-- Steps -->
      <g v-for="s in layout.steps" :key="s.id" class="seq-step" :class="`seq-step--${s.status}`">
        <!-- Arrow -->
        <line
          v-if="s.to && s.from !== s.to"
          :x1="s.fromX"
          :y1="s.y"
          :x2="s.toX - (s.kind === 'request' ? 1.2 : 0)"
          :y2="s.y"
          stroke="#f0f0f0"
          :stroke-width="s.status === 'active' ? 0.45 : 0.35"
          :stroke-opacity="s.status === 'pending' ? 0.25 : s.status === 'error' ? 0.7 : 0.9"
          :stroke-dasharray="s.kind === 'response' ? '1.2 0.8' : undefined"
          marker-end="url(#seq-arrow)"
        />
        <!-- Self-call bracket -->
        <path
          v-else-if="!s.to"
          :d="`M ${s.fromX} ${s.y} h 5 v 3 h -5`"
          fill="none"
          stroke="#f0f0f0"
          stroke-width="0.35"
          :stroke-opacity="s.status === 'pending' ? 0.25 : 0.85"
        />

        <!-- Step number circle -->
        <circle
          :cx="s.fromX"
          :cy="s.y"
          :r="expanded ? 2 : 1.6"
          fill="#f5f5f5"
          :opacity="s.status === 'pending' ? 0.35 : 1"
        />
        <text
          :x="s.fromX"
          :y="s.y + 0.7"
          text-anchor="middle"
          :font-size="expanded ? 2 : 1.7"
          font-weight="700"
          fill="#0a0a0c"
          font-family="ui-sans-serif, system-ui, sans-serif"
        >
          {{ s.num }}
        </text>

        <!-- Label -->
        <text
          :x="s.labelX"
          :y="s.y - 1.2"
          :font-size="expanded ? 2.4 : 2.1"
          fill="#e8e8ec"
          :fill-opacity="s.status === 'pending' ? 0.4 : s.status === 'error' ? 0.85 : 1"
          font-family="ui-sans-serif, system-ui, sans-serif"
        >
          {{ stepLabel(s) }}
        </text>
      </g>
    </svg>

    <!-- Live indicator for active generation -->
    <div
      v-if="generating"
      class="pointer-events-none absolute bottom-2 right-2 flex items-center gap-1 rounded-md bg-black/50 px-1.5 py-0.5 text-[10px] text-primary"
    >
      <UIcon name="i-lucide-loader-circle" class="size-3 animate-spin" />
      {{ aiPhase === 'writing' ? t('bots.seq.aiWriting') : t('bots.seq.aiThinking') }}
    </div>
  </div>
</template>

<style scoped>
.seq {
  animation: seq-in 0.45s ease both;
}
@keyframes seq-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}

.seq-step {
  animation: step-in 0.35s ease both;
}
@keyframes step-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

.activation--live {
  animation: act-pulse 1.4s ease-in-out infinite;
}
@keyframes act-pulse {
  0%, 100% { opacity: 0.75; }
  50% { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .seq, .seq-step, .activation--live { animation: none !important; }
}
</style>
