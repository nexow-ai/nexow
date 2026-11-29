<script setup lang="ts">
// Read-only rendering of one whiteboard board element on a shared screen. The
// interactive twin is dashboard/BoardElementBox.vue; this one only paints —
// no drag, no resize, no editing — and sizes its SVG in percentages so it
// needs no live pixel measurements (the shared canvas is %-positioned).
import { boardHeads, isBoardLinearKind, isBoardMediaKind, isBoardRotatableKind, isBoardShapeKind, type BoardElement } from '~/utils/dashboard/boardElement'
import { shapePath, strokePath } from '~/utils/dashboard/boardShapes'
import { routeConnector, type ConnectorPorts, type FracBox } from '~/utils/dashboard/connectorPath'

const props = defineProps<{
  element: BoardElement
  /** The screen's boxes by id/ref, so an attached connector can be routed. */
  boxes?: ReadonlyMap<string, FracBox>
  /** Where this connector's ends sit along shared sides (see connectorPorts). */
  ports?: ConnectorPorts
}>()

const isText = computed(() => props.element.kind === 'text' || props.element.kind === 'note')
const isMedia = computed(() => isBoardMediaKind(props.element.kind))
const isLinear = computed(() => isBoardLinearKind(props.element.kind))
const isShape = computed(() => isBoardShapeKind(props.element.kind))
const isCard = computed(() => ['link', 'doc', 'checklist', 'mermaid'].includes(props.element.kind))
// Drawn in a 100×100 viewBox stretched over the box; strokes stay their real width.
const shapeD = computed(() => (isShape.value ? shapePath(props.element.kind, 100, 100, 2) : null))
const strokeD = computed(() => (props.element.kind === 'draw' ? strokePath(props.element.points, 100, 100) : ''))
const turned = computed(() => (props.element.rotation && isBoardRotatableKind(props.element.kind) ? { transform: `rotate(${props.element.rotation}deg)` } : undefined))
// A bound connector's stored box and dir are kept current by the live canvas, so the
// legacy corner-to-corner line points the right way here too.
const heads = computed(() => boardHeads(props.element))

// An attached connector, routed between its boxes the way the live canvas does it — in
// a nominal pixel space, drawn through a viewBox of this element's own (stored) box and
// stretched onto it, so nothing is measured. Strokes keep their width.
const NOMINAL = { w: 1440, h: 860 }
const routed = computed(() => {
  if (!isLinear.value || !props.boxes) return null
  const r = routeConnector(props.element, props.boxes, NOMINAL, props.ports)
  if (!r) return null
  const e = props.element
  const box = { x: e.fx * NOMINAL.w, y: e.fy * NOMINAL.h, w: Math.max(1, e.fw * NOMINAL.w), h: Math.max(1, e.fh * NOMINAL.h) }
  return {
    d: r.d,
    viewBox: `${box.x} ${box.y} ${box.w} ${box.h}`,
    label: { left: `${((r.mid.x - box.x) / box.w) * 100}%`, top: `${((r.mid.y - box.y) / box.h) * 100}%` }
  }
})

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
  let p: { x1: string; y1: string; x2: string; y2: string }
  switch (props.element.dir ?? 'h') {
    case 'v': p = { x1: '50%', y1: '4%', x2: '50%', y2: '96%' }; break
    case 'dd': p = { x1: '4%', y1: '4%', x2: '96%', y2: '96%' }; break
    case 'du': p = { x1: '4%', y1: '96%', x2: '96%', y2: '4%' }; break
    default: p = { x1: '4%', y1: '50%', x2: '96%', y2: '50%' }
  }
  // Same as the live canvas: `reverse` puts the head on the other end.
  return props.element.reverse ? { x1: p.x2, y1: p.y2, x2: p.x1, y2: p.y1 } : p
})
const markerId = computed(() => `sb-ah-${props.element.id}`)
</script>

<template>
  <div class="relative h-full w-full" :style="turned">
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
    <svg v-else-if="element.kind === 'rect' || element.kind === 'ellipse'" class="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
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
        v-else
        cx="50%"
        cy="50%"
        rx="48%"
        ry="48%"
        :style="{ stroke: ink, fill: ink, fillOpacity: element.filled ? 0.18 : 0, strokeWidth: thickness }"
      />
    </svg>
    <svg v-else-if="shapeD" class="absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <path
        :d="shapeD"
        vector-effect="non-scaling-stroke"
        stroke-linejoin="round"
        :style="{ stroke: ink, fill: ink, fillOpacity: element.filled ? 0.18 : 0, strokeWidth: thickness }"
      />
    </svg>
    <svg v-else-if="strokeD" class="absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <path :d="strokeD" fill="none" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round" :style="{ stroke: ink, strokeWidth: thickness }" />
    </svg>
    <svg v-else-if="routed" class="absolute inset-0 h-full w-full overflow-visible" :viewBox="routed.viewBox" preserveAspectRatio="none" aria-hidden="true">
      <defs v-if="heads.start || heads.end">
        <marker :id="markerId" markerWidth="7" markerHeight="6" refX="5.5" refY="3" orient="auto-start-reverse">
          <path d="M0,0 L6,3 L0,6 z" :style="{ fill: ink }" />
        </marker>
      </defs>
      <path
        :d="routed.d"
        fill="none"
        vector-effect="non-scaling-stroke"
        stroke-linecap="round"
        stroke-linejoin="round"
        :marker-start="heads.start ? `url(#${markerId})` : undefined"
        :marker-end="heads.end ? `url(#${markerId})` : undefined"
        :style="{ stroke: ink, strokeWidth: thickness }"
      />
    </svg>
    <svg v-else-if="isLinear" class="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
      <defs v-if="heads.start || heads.end">
        <marker :id="markerId" markerWidth="7" markerHeight="6" refX="5.5" refY="3" orient="auto-start-reverse">
          <path d="M0,0 L6,3 L0,6 z" :style="{ fill: ink }" />
        </marker>
      </defs>
      <line
        v-bind="linePts"
        stroke-linecap="round"
        :marker-start="heads.start ? `url(#${markerId})` : undefined"
        :marker-end="heads.end ? `url(#${markerId})` : undefined"
        :style="{ stroke: ink, strokeWidth: thickness }"
      />
    </svg>
    <div
      v-else-if="element.kind === 'frame'"
      class="absolute inset-0 rounded-xl border-[1.5px] border-dashed"
      :style="{ borderColor: element.color || 'var(--ui-border-accented, #94a3b8)' }"
    >
      <span
        v-if="hasContent"
        class="absolute left-3 top-2 truncate font-semibold"
        :style="{ fontSize: `${fontSize}px`, color: element.color || 'var(--ui-text-muted, #64748b)' }"
      >{{ element.content }}</span>
    </div>
    <DashboardBoardElementCard v-else-if="isCard" :element="element" />

    <!-- Text: fills the box (text / note) or sits centred (shapes / lines) -->
    <div
      v-if="isText && hasContent"
      class="absolute inset-0 overflow-hidden whitespace-pre-wrap break-words"
      :class="element.kind === 'note' ? 'p-3' : 'p-2.5'"
      :style="{ fontSize: `${fontSize}px`, lineHeight: 1.35, color: ink }"
    >{{ element.content }}</div>
    <div
      v-else-if="routed && hasContent"
      class="absolute -translate-x-1/2 -translate-y-1/2 whitespace-pre-wrap break-words rounded-md px-2 py-0.5 text-center"
      :style="{ ...routed.label, fontSize: `${fontSize}px`, lineHeight: 1.35, color: ink, background: 'var(--ui-bg, #ffffff)' }"
    >{{ element.content }}</div>
    <div
      v-else-if="(isShape || isLinear) && hasContent"
      class="absolute inset-0 flex items-center justify-center"
    >
      <div
        class="max-h-full overflow-hidden whitespace-pre-wrap break-words text-center"
        :class="isLinear ? 'max-w-[85%] rounded-md px-2 py-0.5' : 'max-w-[calc(100%-2rem)]'"
        :style="{
          fontSize: `${fontSize}px`,
          lineHeight: 1.35,
          color: isShape ? 'var(--ui-text-highlighted, #0f172a)' : ink,
          background: isLinear ? 'var(--ui-bg, #ffffff)' : 'transparent'
        }"
      >{{ element.content }}</div>
    </div>
  </div>
</template>
