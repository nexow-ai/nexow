<script setup lang="ts">
// The board tools' controls over the screen on display (state: useBoardTools): the
// find box, the presenter's bar, the pen's palette and the minimap. Positioned over
// the canvas viewport, not inside the zoomed content, so they stay put and readable.
import { BOARD_PALETTE, BOARD_THICKNESS, type BoardElement } from '~/utils/dashboard/boardElement'
import type { BoardTools } from '~/widgets/dashboards/canvas/useBoardTools'

const props = defineProps<{
  tools: BoardTools
  elements: BoardElement[]
  /** Widgets and groups, in fractions. */
  boxes: Array<{ id: string; fx: number; fy: number; fw: number; fh: number }>
  size: { w: number; h: number }
  zoom: number
  canvasEl: HTMLElement | null
}>()

const { t } = useI18n({ useScope: 'global' })
const tools = props.tools

// ---- Find ----------------------------------------------------------------------
const searchInput = ref<{ inputRef?: HTMLInputElement } | null>(null)
watch(() => tools.searchOpen.value, (open) => {
  if (open) void nextTick(() => searchInput.value?.inputRef?.focus())
})
function onSearchKey(e: KeyboardEvent) {
  e.stopPropagation()
  if (e.key === 'Enter') { e.preventDefault(); tools.goTo(e.shiftKey ? -1 : 1) }
  else if (e.key === 'Escape') { e.preventDefault(); tools.closeSearch(); props.canvasEl?.focus({ preventScroll: true }) }
}

// ---- Minimap -------------------------------------------------------------------
const MAP_W = 200
const MAP_H = 130
const view = ref({ x: 0, y: 0, w: 1, h: 1 })
function readView() {
  const el = props.canvasEl
  if (!el) return
  const z = props.zoom || 1
  view.value = { x: el.scrollLeft / z, y: el.scrollTop / z, w: el.clientWidth / z, h: el.clientHeight / z }
}
let watched: HTMLElement | null = null
watch(() => [props.canvasEl, tools.minimapOn.value] as const, ([el, on]) => {
  watched?.removeEventListener('scroll', readView)
  watched = on ? el : null
  watched?.addEventListener('scroll', readView, { passive: true })
  readView()
}, { immediate: true })
watch(() => [props.zoom, props.size.w, props.size.h], readView)
onBeforeUnmount(() => watched?.removeEventListener('scroll', readView))

const px = (b: { fx: number; fy: number; fw: number; fh: number }) => ({ x: b.fx * props.size.w, y: b.fy * props.size.h, w: b.fw * props.size.w, h: b.fh * props.size.h })
const mapBoxes = computed(() => props.boxes.map(px))
const mapElements = computed(() => props.elements.filter((e) => !(e.from && e.to)).map((e) => ({ ...px(e), kind: e.kind, color: e.color })))
// Everything on the board plus where the view is, with a margin.
const world = computed(() => {
  const all = [...mapBoxes.value, ...mapElements.value, view.value]
  const x0 = Math.min(...all.map((b) => b.x))
  const y0 = Math.min(...all.map((b) => b.y))
  const x1 = Math.max(...all.map((b) => b.x + b.w))
  const y1 = Math.max(...all.map((b) => b.y + b.h))
  const m = Math.max(x1 - x0, y1 - y0) * 0.04
  return { x: x0 - m, y: y0 - m, w: x1 - x0 + 2 * m, h: y1 - y0 + 2 * m }
})
const mapEl = ref<SVGSVGElement | null>(null)
/** Centre the view on the board point under the pointer (click or drag). */
function panTo(e: PointerEvent) {
  const svg = mapEl.value
  const el = props.canvasEl
  const m = svg?.getScreenCTM()
  if (!svg || !el || !m) return
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse())
  const z = props.zoom || 1
  el.scrollTo({ left: (p.x - view.value.w / 2) * z, top: (p.y - view.value.h / 2) * z, behavior: 'instant' })
}
function mapDown(e: PointerEvent) {
  if (e.button !== 0) return
  e.preventDefault()
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  panTo(e)
}
function mapMove(e: PointerEvent) {
  if ((e.currentTarget as Element).hasPointerCapture(e.pointerId)) panTo(e)
}
</script>

<template>
  <!-- Find on the board -->
  <div
    v-if="tools.searchOpen.value"
    class="absolute right-4 top-3 z-[62] flex items-center gap-1 rounded-lg border border-default bg-elevated/95 p-1 shadow-lg backdrop-blur"
  >
    <UInput
      ref="searchInput"
      v-model="tools.query.value"
      size="sm"
      icon="i-lucide-search"
      variant="none"
      class="w-56"
      :placeholder="t('widget.board.find')"
      :aria-label="t('widget.board.find')"
      @keydown="onSearchKey"
    />
    <span class="min-w-10 text-center text-xs tabular-nums text-muted">
      {{ tools.matches.value.length ? `${Math.max(0, tools.hit.value) + 1}/${tools.matches.value.length}` : (tools.query.value.trim() ? '0' : '') }}
    </span>
    <UButton icon="i-lucide-chevron-up" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.findPrev')" :disabled="!tools.matches.value.length" @click="tools.goTo(-1)" />
    <UButton icon="i-lucide-chevron-down" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.findNext')" :disabled="!tools.matches.value.length" @click="tools.goTo(1)" />
    <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.close')" @click="tools.closeSearch()" />
  </div>

  <!-- Presenting the frames -->
  <div
    v-if="tools.presenting.value"
    class="absolute bottom-5 left-1/2 z-[62] flex -translate-x-1/2 items-center gap-1 rounded-full border border-default bg-elevated/95 px-2 py-1 shadow-lg backdrop-blur"
  >
    <UButton icon="i-lucide-chevron-left" color="neutral" variant="ghost" size="sm" square :aria-label="t('widget.board.prevFrame')" :disabled="tools.presenting.value.index === 0" @click="tools.stepPresenting(-1)" />
    <span class="max-w-72 truncate px-1 text-sm text-highlighted">{{ tools.presentTitle.value }}</span>
    <span class="text-xs tabular-nums text-muted">{{ tools.presenting.value.index + 1 }} / {{ tools.presenting.value.ids.length }}</span>
    <UButton icon="i-lucide-chevron-right" color="neutral" variant="ghost" size="sm" square :aria-label="t('widget.board.nextFrame')" :disabled="tools.presenting.value.index >= tools.presenting.value.ids.length - 1" @click="tools.stepPresenting(1)" />
    <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="sm" square :aria-label="t('widget.board.stopPresenting')" @click="tools.stopPresenting()" />
  </div>

  <!-- The pen's palette -->
  <div
    v-if="tools.penOn.value"
    class="absolute left-1/2 top-3 z-[62] flex -translate-x-1/2 items-center gap-1 rounded-full border border-default bg-elevated/95 px-2 py-1 shadow-lg backdrop-blur"
  >
    <UIcon name="i-lucide-pen-line" class="size-4 text-primary" />
    <span class="px-1 text-xs text-muted">{{ t('widget.board.penHint') }}</span>
    <button
      v-for="c in BOARD_PALETTE"
      :key="c || 'theme'"
      type="button"
      class="size-4 rounded-full border"
      :class="tools.penColor.value === c ? 'border-primary ring-2 ring-primary/40' : 'border-default'"
      :style="{ background: c || 'var(--ui-text, #334155)' }"
      :aria-label="t('widget.board.color')"
      :aria-pressed="tools.penColor.value === c"
      @click="tools.penColor.value = c"
    />
    <UButton icon="i-lucide-minus" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.thinner')" :disabled="tools.penWidth.value <= BOARD_THICKNESS.min" @click="tools.penWidth.value--" />
    <UButton icon="i-lucide-plus" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.thicker')" :disabled="tools.penWidth.value >= BOARD_THICKNESS.max" @click="tools.penWidth.value++" />
    <UButton :label="t('widget.board.penDone')" color="primary" variant="soft" size="xs" @click="tools.togglePen(false)" />
  </div>

  <!-- Minimap: the whole board and where the view is; click or drag to go there. -->
  <div
    v-if="tools.minimapOn.value"
    class="absolute bottom-4 left-4 z-[61] overflow-hidden rounded-lg border border-default bg-elevated/90 shadow-md backdrop-blur"
  >
    <svg
      ref="mapEl"
      :width="MAP_W"
      :height="MAP_H"
      :viewBox="`${world.x} ${world.y} ${world.w} ${world.h}`"
      preserveAspectRatio="xMidYMid meet"
      class="block cursor-pointer touch-none"
      role="img"
      :aria-label="t('widget.board.minimap')"
      @pointerdown="mapDown"
      @pointermove="mapMove"
    >
      <rect v-for="(b, i) in mapBoxes" :key="`w${i}`" :x="b.x" :y="b.y" :width="b.w" :height="b.h" rx="6" class="fill-[var(--ui-text-dimmed)]" fill-opacity="0.35" />
      <template v-for="(e, i) in mapElements" :key="`e${i}`">
        <rect v-if="e.kind === 'frame'" :x="e.x" :y="e.y" :width="e.w" :height="e.h" fill="none" stroke-dasharray="8 6" vector-effect="non-scaling-stroke" class="stroke-[var(--ui-border-accented)]" />
        <rect v-else :x="e.x" :y="e.y" :width="e.w" :height="e.h" rx="4" :style="{ fill: e.kind === 'note' ? e.color || '#fef08a' : e.color || 'var(--ui-primary)' }" :fill-opacity="e.kind === 'note' ? 0.9 : 0.45" />
      </template>
      <rect :x="view.x" :y="view.y" :width="view.w" :height="view.h" fill="none" vector-effect="non-scaling-stroke" stroke-width="1.5" class="stroke-primary" />
    </svg>
  </div>
</template>
