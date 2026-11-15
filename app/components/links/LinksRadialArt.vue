<script setup lang="ts">
// The Links tab's map of everything this widget is wired to. Nodes carry the
// real mark — a venue logo (OANDA, Binance, …), a widget thumbnail, or that
// widget's connector logos — instead of a generic plug/cube. Widgets are
// square; sources stay circular brand chips. Edges are the declared graph
// (hub spokes PLUS neighbour-to-neighbour chords), laid out on concentric
// rings so a busy wiring does not collapse into one crowded star.
//
// The viewport is navigable; the graph art remains aria-hidden because the
// "My wiring" list is the accessible data/control surface. With nothing wired yet, three faint example nodes stand in.
import { computed, ref, watch } from 'vue'
import { WIRING_CENTER_ID, layoutWiringGraph, type WiringGraphEdge } from '~/utils/links/wiringGraph'
import type { LinksRadialEdge, LinksRadialKind, LinksRadialNode } from './radialTypes'

const props = withDefaults(
  defineProps<{
    centerIcon?: string
    centerImage?: string
    centerLabel?: string
    nodes: LinksRadialNode[]
    edges?: LinksRadialEdge[]
  }>(),
  { centerIcon: 'i-lucide-box' }
)

const KIND_ICON: Record<LinksRadialKind, string> = {
  widget: 'i-lucide-layout-dashboard',
  connection: 'i-lucide-plug',
  bot: 'i-lucide-bot',
  agent: 'i-lucide-brain-circuit',
  backend: 'i-lucide-server'
}

const PLACEHOLDER_NODES: LinksRadialNode[] = [
  { id: '__ph-widget', kind: 'widget', label: '' },
  { id: '__ph-connection', kind: 'connection', label: '' },
  { id: '__ph-bot', kind: 'bot', label: '' }
]

const isPlaceholder = computed(() => props.nodes.length === 0)
const displayNodes = computed(() => (props.nodes.length ? props.nodes : PLACEHOLDER_NODES))

const displayEdges = computed<WiringGraphEdge[]>(() => {
  if (isPlaceholder.value) {
    return displayNodes.value.map((n) => ({ from: WIRING_CENTER_ID, to: n.id }))
  }
  if (props.edges?.length) {
    return props.edges.map((e) => ({
      from: e.from,
      to: e.to,
      bidirectional: e.bidirectional
    }))
  }
  return displayNodes.value.map((n) => ({ from: WIRING_CENTER_ID, to: n.id }))
})

function colorFor(node: LinksRadialNode): string {
  if (node.kind === 'agent' && node.accent) return node.accent
  switch (node.kind) {
    case 'connection': return 'var(--ui-info)'
    case 'bot': return 'var(--ui-warning)'
    case 'backend': return 'var(--ui-warning)'
    case 'agent': return 'var(--ui-secondary)'
    default: return 'var(--ui-primary)'
  }
}

const byId = computed(() => new Map(displayNodes.value.map((n) => [n.id, n])))

const positions = ref<Record<string, { x: number; y: number }>>({})
const viewport = ref<HTMLElement | null>(null)
const camera = ref({ x: 0, y: 0, zoom: 1 })
const { t } = useI18n({ useScope: 'global' })
const layout = computed(() => layoutWiringGraph(displayNodes.value, displayEdges.value, positions.value))
function zoomBy(factor: number) {
  camera.value = { ...camera.value, zoom: Math.min(4, Math.max(0.15, camera.value.zoom * factor)) }
}
function fit() {
  const points = [{ x: 50, y: 50 }, ...layout.value.nodes]
  const xs = points.map(p => p.x), ys = points.map(p => p.y)
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
  const zoom = Math.min(1, 85 / Math.max(maxX - minX + 24, maxY - minY + 24))
  camera.value = { x: (50 - (maxX + minX) / 2) * zoom, y: (50 - (maxY + minY) / 2) * zoom, zoom }
}
function reset() { positions.value = {}; fit() }
watch(() => props.centerLabel + ':' + props.nodes.map(n => n.id).join('|'), reset, { immediate: true })
let gesture: { pointerId: number; x: number; y: number; node?: string; origin: { x: number; y: number } } | null = null
function startDrag(event: PointerEvent, node?: string) {
  if (event.button !== 0 || isPlaceholder.value) return
  const point = node ? layout.value.nodes.find(n => n.id === node) : camera.value
  if (!point) return
  event.preventDefault(); event.stopPropagation()
  gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, node, origin: { x: point.x, y: point.y } }
  viewport.value?.setPointerCapture?.(event.pointerId)
}
function move(event: PointerEvent) {
  if (!gesture || gesture.pointerId !== event.pointerId || !viewport.value) return
  const rect = viewport.value.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const divisor = gesture.node ? camera.value.zoom : 1
  const x = gesture.origin.x + (event.clientX - gesture.x) * 100 / rect.width / divisor
  const y = gesture.origin.y + (event.clientY - gesture.y) * 100 / rect.height / divisor
  if (gesture.node) positions.value = { ...positions.value, [gesture.node]: { x, y } }
  else camera.value = { ...camera.value, x, y }
}
function endDrag() { gesture = null }
function onKey(event: KeyboardEvent) {
  if (event.key === '+' || event.key === '=') zoomBy(1.2)
  else if (event.key === '-') zoomBy(1 / 1.2)
  else if (event.key === '0') fit()
  else if (event.key.startsWith('Arrow')) {
    const dx = event.key === 'ArrowLeft' ? 5 : event.key === 'ArrowRight' ? -5 : 0
    const dy = event.key === 'ArrowUp' ? 5 : event.key === 'ArrowDown' ? -5 : 0
    camera.value = { ...camera.value, x: camera.value.x + dx, y: camera.value.y + dy }
  } else return
  event.preventDefault()
}

const nodesWithPosition = computed(() =>
  layout.value.nodes.map((p) => {
    const n = byId.value.get(p.id)!
    return {
      ...n,
      x: p.x,
      y: p.y,
      index: p.index + p.ring * 10,
      color: colorFor(n),
      square: n.kind === 'widget'
    }
  })
)

const drawnEdges = computed(() =>
  layout.value.edges.map((e) => {
    const tipId = e.from === WIRING_CENTER_ID ? e.to : e.to === WIRING_CENTER_ID ? e.from : e.to
    const neighbor = byId.value.get(tipId)
    return {
      ...e,
      color: neighbor ? colorFor(neighbor) : 'var(--ui-primary)',
      d: `M ${e.x1} ${e.y1} Q ${e.cx} ${e.cy} ${e.x2} ${e.y2}`
    }
  })
)

const ringCount = computed(() =>
  layout.value.nodes.reduce((max, n) => Math.max(max, n.ring + 1), 1)
)
</script>

<template>
  <div
    class="links-radial relative mx-auto w-full"
  >
    <div class="flex flex-wrap items-center justify-end gap-1 pb-2" role="toolbar" :aria-label="t('widget.wires.navigation')">
      <button type="button" class="rounded p-1.5 hover:bg-elevated" :aria-label="t('widget.wires.zoomOut')" @click="zoomBy(1 / 1.2)">−</button>
      <output class="min-w-10 text-center text-xs text-muted">{{ Math.round(camera.zoom * 100) }}%</output>
      <button type="button" class="rounded p-1.5 hover:bg-elevated" :aria-label="t('widget.wires.zoomIn')" @click="zoomBy(1.2)">+</button>
      <button type="button" class="rounded px-2 py-1 text-xs hover:bg-elevated" @click="fit">{{ t('widget.wires.fit') }}</button>
      <button type="button" class="rounded px-2 py-1 text-xs hover:bg-elevated" @click="reset">{{ t('widget.wires.reset') }}</button>
    </div>
    <div ref="viewport" class="relative aspect-square min-h-52 w-full touch-none overflow-hidden rounded-lg border border-default outline-none focus-visible:ring-2 focus-visible:ring-primary" tabindex="0" :aria-label="t('widget.wires.navigation')" @pointerdown.self="startDrag($event)" @pointermove="move" @pointerup="endDrag" @pointercancel="endDrag" @lostpointercapture="endDrag" @keydown="onKey" @wheel.ctrl.prevent="zoomBy($event.deltaY < 0 ? 1.1 : 1 / 1.1)">
    <div class="absolute inset-0 origin-center" aria-hidden="true" :style="{ transform: `translate(${camera.x}%, ${camera.y}%) scale(${camera.zoom})` }" @pointerdown.self="startDrag($event)"
  >
    <svg
      class="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      viewBox="0 0 100 100"
      preserveAspectRatio="xMidYMid meet"
    >
      <circle
        v-for="r in ringCount"
        :key="`ring-${r}`"
        cx="50"
        cy="50"
        :r="ringCount === 1 ? 36 : 26 + (r - 1) * 13"
        fill="none"
        stroke="var(--ui-border)"
        stroke-width="0.4"
        stroke-opacity="0.45"
        stroke-dasharray="1.4 2.8"
        class="orbit-ring"
      />
      <path
        v-for="e in drawnEdges"
        :key="e.id"
        class="flow-line"
        :d="e.d"
        fill="none"
        :stroke="e.color"
        stroke-width="0.8"
        stroke-linecap="round"
        :stroke-opacity="isPlaceholder ? 0.18 : 0.5"
      />
    </svg>

    <div class="center-dot absolute left-1/2 top-1/2 flex size-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center overflow-hidden rounded-lg">
      <img
        v-if="centerImage"
        :src="centerImage"
        :alt="centerLabel || ''"
        class="size-full object-cover"
      >
      <UIcon v-else :name="centerIcon" class="size-5" />
    </div>

    <div
      v-for="n in nodesWithPosition"
      :key="n.id"
      :title="[n.label, n.detail].filter(Boolean).join(' · ')"
      class="node absolute flex cursor-grab flex-col items-center"
      @pointerdown="startDrag($event, n.id)"
      :class="{ 'node--placeholder': isPlaceholder }"
      :style="{ left: n.x + '%', top: n.y + '%', transform: 'translate(-50%,-50%)', animationDelay: n.index * 60 + 'ms' }"
    >
      <span
        class="node-dot flex items-center justify-center overflow-hidden border bg-default"
        :class="n.square ? 'node-dot--square size-8 rounded-md' : 'size-8 rounded-full'"
        :style="isPlaceholder ? {} : { borderColor: `color-mix(in oklch, ${n.color} 55%, transparent)`, color: n.color }"
      >
        <img
          v-if="n.imageUrl"
          :src="n.imageUrl"
          :alt="n.label"
          class="size-full"
          :class="n.square ? 'object-cover' : (n.logoFit === 'cover' ? 'object-cover' : 'object-contain p-0.5')"
        >
        <img
          v-else-if="n.logoUrl"
          :src="n.logoUrl"
          :alt="n.label"
          class="size-full"
          :class="n.logoFit === 'cover' ? 'object-cover' : 'object-contain p-0.5'"
        >
        <WidgetsConnectionsIcons
          v-else-if="n.widgetId"
          :widgets="[{ id: n.widgetId, title: n.label }]"
          size="sm"
        >
          <UIcon :name="n.icon || KIND_ICON[n.kind]" class="size-3.5" />
        </WidgetsConnectionsIcons>
        <UIcon v-else :name="n.icon || KIND_ICON[n.kind]" class="size-3.5" />
      </span>
      <span v-if="n.label" class="node-label mt-0.5 max-w-[4.6rem] truncate text-center text-[8.5px] font-medium leading-tight text-highlighted">
        {{ n.label }}
      </span>
      <span v-if="n.detail" class="node-detail max-w-[4.6rem] truncate text-center text-[8px] leading-tight text-dimmed">
        {{ n.detail }}
      </span>
    </div>
    </div>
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

.node-dot--square {
  background:
    color-mix(in oklch, var(--ui-bg-elevated) 90%, transparent);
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
