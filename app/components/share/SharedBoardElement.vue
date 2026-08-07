<script setup lang="ts">
// Read-only rendering of one whiteboard board element on a shared screen. The
// interactive twin is dashboard/BoardElementBox.vue; this one only paints —
// no drag, no resize, no editing — and sizes its SVG in percentages so it
// needs no live pixel measurements (the shared canvas is %-positioned).
import { isBoardMediaKind, type BoardElement } from '~/utils/dashboard/boardElement'

const props = defineProps<{ element: BoardElement }>()

const isText = computed(() => props.element.kind === 'text' || props.element.kind === 'note')
const isMedia = computed(() => isBoardMediaKind(props.element.kind))
const isLinear = computed(() => props.element.kind === 'line' || props.element.kind === 'arrow')

const ink = computed(() =>
  props.element.kind === 'note' ? '#1f2937' : props.element.color || 'var(--ui-text, #334155)'
)
const fontSize = computed(() => props.element.fontSize ?? 16)
const thickness = computed(() => props.element.thickness ?? 2)
const hasContent = computed(() => !!(props.element.content ?? '').trim())
const hasSrc = computed(() => !!(props.element.src ?? '').trim())

// Percentage endpoints per orientation (the read-only trade-off: a hair less
// padding fidelity than the live canvas, but zero measuring).
const linePts = computed(() => {
  switch (props.element.dir ?? 'h') {
    case 'v': return { x1: '50%', y1: '4%', x2: '50%', y2: '96%' }
    case 'dd': return { x1: '4%', y1: '4%', x2: '96%', y2: '96%' }
    case 'du': return { x1: '4%', y1: '96%', x2: '96%', y2: '4%' }
    default: return { x1: '4%', y1: '50%', x2: '96%', y2: '50%' }
  }
})
const markerId = computed(() => `sb-ah-${props.element.id}`)
</script>

<template>
  <div class="relative h-full w-full">
    <!-- Note paper -->
    <div
      v-if="element.kind === 'note'"
      class="absolute inset-0 rounded-lg shadow-sm"
      :style="{ background: element.color || '#fef08a' }"
    />

    <!-- Uploaded image / video -->
    <div
      v-if="isMedia && hasSrc"
      class="absolute inset-0 overflow-hidden rounded-lg"
    >
      <img
        v-if="element.kind === 'image'"
        :src="element.src"
        alt=""
        class="h-full w-full object-contain"
        draggable="false"
      >
      <video
        v-else
        :src="element.src"
        class="h-full w-full object-contain"
        controls
        playsinline
        preload="metadata"
      />
    </div>

    <!-- Shape / line drawing -->
    <svg v-else-if="!isText" class="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
      <rect
        v-if="element.kind === 'rect'"
        x="2%"
        y="2%"
        width="96%"
        height="96%"
        rx="8"
        :style="{ stroke: ink, fill: ink, fillOpacity: element.filled ? 0.18 : 0, strokeWidth: thickness }"
      />
      <ellipse
        v-else-if="element.kind === 'ellipse'"
        cx="50%"
        cy="50%"
        rx="48%"
        ry="48%"
        :style="{ stroke: ink, fill: ink, fillOpacity: element.filled ? 0.18 : 0, strokeWidth: thickness }"
      />
      <template v-else-if="isLinear || element.kind === 'line' || element.kind === 'arrow'">
        <defs v-if="element.kind === 'arrow'">
          <marker :id="markerId" markerWidth="7" markerHeight="6" refX="5.5" refY="3" orient="auto">
            <path d="M0,0 L6,3 L0,6 z" :style="{ fill: ink }" />
          </marker>
        </defs>
        <line
          v-bind="linePts"
          stroke-linecap="round"
          :marker-end="element.kind === 'arrow' ? `url(#${markerId})` : undefined"
          :style="{ stroke: ink, strokeWidth: thickness }"
        />
      </template>
    </svg>

    <!-- Text: fills the box (text / note) or sits centred (shapes / lines) -->
    <div
      v-if="isText && hasContent"
      class="absolute inset-0 overflow-hidden whitespace-pre-wrap break-words"
      :class="element.kind === 'note' ? 'p-3' : 'p-2.5'"
      :style="{ fontSize: `${fontSize}px`, lineHeight: 1.35, color: ink }"
    >{{ element.content }}</div>
    <div
      v-else-if="!isText && !isMedia && hasContent"
      class="absolute inset-0 flex items-center justify-center"
    >
      <div
        class="max-h-full overflow-hidden whitespace-pre-wrap break-words text-center"
        :class="isLinear ? 'max-w-[85%] rounded-md px-2 py-0.5' : 'max-w-[calc(100%-2rem)]'"
        :style="{
          fontSize: `${fontSize}px`,
          lineHeight: 1.35,
          color: ink,
          background: isLinear ? 'var(--ui-bg, #ffffff)' : 'transparent'
        }"
      >{{ element.content }}</div>
    </div>
  </div>
</template>
