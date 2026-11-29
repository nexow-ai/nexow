<script setup lang="ts">
// The bar over a multi-selection of board elements: align, distribute, restack,
// duplicate, delete — each one undo step. Alignment reuses the copilot's pure arrange
// planner (planArrange), so a hand alignment and a spoken one are the same move.
// Counter-scaled against the canvas zoom so it stays readable at 10%.
import { BOARD_NOTE_COLORS, BOARD_PALETTE, isBoardLinearKind, type BoardElement } from '~/utils/dashboard/boardElement'
import { planArrange, screenBoxes } from '~/copilot/canvasArrange'
import { planElementOps } from '~/copilot/canvasElements'

const props = defineProps<{
  dashboardId: string
  ids: string[]
  elements: BoardElement[]
  size: { w: number; h: number }
  zoom: number
}>()
const emit = defineEmits<{ duplicate: []; cleared: [] }>()

const { t } = useI18n({ useScope: 'global' })
const { dashboards, applyArrangeMoves, reorderBoardElements, applyBoardPlan } = useDashboards()

const picked = computed(() => {
  const want = new Set(props.ids)
  return props.elements.filter((e) => want.has(e.id))
})
// Pixel box of the selection; the bar sits just above it (below when it's at the top).
const box = computed(() => {
  const els = picked.value
  if (!els.length) return null
  const x0 = Math.min(...els.map((e) => e.fx)) * props.size.w
  const y0 = Math.min(...els.map((e) => e.fy)) * props.size.h
  const y1 = Math.max(...els.map((e) => e.fy + e.fh)) * props.size.h
  return { x: x0, y: y0, bottom: y1 }
})
const above = computed(() => (box.value?.y ?? 0) * props.zoom > 56)

function arrange(input: Record<string, unknown>) {
  const d = dashboards.value.find((x) => x.id === props.dashboardId)
  if (!d) return
  const plan = planArrange(screenBoxes(d), { ...input, ids: props.ids })
  if (plan.moves.length) applyArrangeMoves(plan.moves, d.id)
}
/** Run board ops through the copilot's planner, so a frame or a connector made here is
 *  the same as one the copilot makes (validated, bound, one undo step). */
function runOps(ops: Array<Record<string, unknown>>) {
  const d = dashboards.value.find((x) => x.id === props.dashboardId)
  if (!d) return
  const plan = planElementOps(ops, d.boardElements ?? [], props.size, screenBoxes(d).filter((b) => b.kind !== 'element'))
  applyBoardPlan(plan, d.id)
}

// Things a frame or an arrow can hold or join: not the lines themselves.
const solids = computed(() => picked.value.filter((e) => !isBoardLinearKind(e.kind)))

/** A titled frame round the selection, with a little room inside. */
function wrapInFrame() {
  const els = solids.value
  if (!els.length || !props.size.w || !props.size.h) return
  const px = 24 / props.size.w
  const py = 24 / props.size.h
  const title = 40 / props.size.h
  const x0 = Math.min(...els.map((e) => e.fx)) - px
  const y0 = Math.min(...els.map((e) => e.fy)) - py - title
  const x1 = Math.max(...els.map((e) => e.fx + e.fw)) + px
  const y1 = Math.max(...els.map((e) => e.fy + e.fh)) + py
  runOps([{ op: 'add', kind: 'frame', content: t('widget.board.frame'), x: Math.max(0, x0), y: Math.max(0, y0), w: x1 - Math.max(0, x0), h: y1 - Math.max(0, y0) }])
}

/** Arrows from each box to the next, in reading order along the way they're spread. */
function connectInOrder() {
  const els = solids.value.filter((e) => e.kind !== 'frame')
  if (els.length < 2) return
  const cx = (e: BoardElement) => e.fx + e.fw / 2
  const cy = (e: BoardElement) => e.fy + e.fh / 2
  const spread = (f: (e: BoardElement) => number) => Math.max(...els.map(f)) - Math.min(...els.map(f))
  const byX = spread(cx) * props.size.w >= spread(cy) * props.size.h
  const order = [...els].sort((a, b) => (byX ? cx(a) - cx(b) || cy(a) - cy(b) : cy(a) - cy(b) || cx(a) - cx(b)))
  runOps(order.slice(1).map((e, i) => ({ op: 'connect', from: order[i]!.id, to: e.id })))
}

// Notes take paper colours, everything else ink; a mixed selection gets both rows.
const hasNotes = computed(() => picked.value.some((e) => e.kind === 'note'))
const hasInk = computed(() => picked.value.some((e) => e.kind !== 'note'))
function paint(color: string, notes: boolean) {
  const updates = picked.value.filter((e) => (e.kind === 'note') === notes && !e.locked).map((e) => ({ id: e.id, patch: { color } }))
  if (updates.length) applyBoardPlan({ adds: [], updates, removes: [] }, props.dashboardId)
}

function remove() {
  applyBoardPlan({ adds: [], updates: [], removes: [...props.ids] }, props.dashboardId)
  emit('cleared')
}

const ALIGN = [
  { edge: 'left', icon: 'i-lucide-align-start-vertical', label: 'alignLeft' },
  { edge: 'center_x', icon: 'i-lucide-align-center-vertical', label: 'alignCenterX' },
  { edge: 'right', icon: 'i-lucide-align-end-vertical', label: 'alignRight' },
  { edge: 'top', icon: 'i-lucide-align-start-horizontal', label: 'alignTop' },
  { edge: 'center_y', icon: 'i-lucide-align-center-horizontal', label: 'alignCenterY' },
  { edge: 'bottom', icon: 'i-lucide-align-end-horizontal', label: 'alignBottom' }
] as const
</script>

<template>
  <div
    v-if="box"
    data-board-tool
    class="absolute z-[47] flex items-center gap-0.5 rounded-lg border border-default bg-elevated/95 px-1 py-0.5 shadow-md backdrop-blur"
    :style="{
      left: `${box.x}px`,
      top: above ? `${box.y}px` : `${box.bottom}px`,
      transform: `${above ? 'translateY(calc(-100% - 8px))' : 'translateY(8px)'} scale(${1 / zoom})`,
      transformOrigin: above ? 'bottom left' : 'top left'
    }"
    @pointerdown.stop
    @click.stop
  >
    <span class="px-1.5 text-xs text-muted">{{ t('widget.board.selected', { count: picked.length }) }}</span>
    <span class="mx-0.5 h-4 w-px bg-default" />
    <UTooltip v-for="a in ALIGN" :key="a.edge" :text="t(`widget.board.${a.label}`)">
      <UButton :icon="a.icon" color="neutral" variant="ghost" size="xs" square :aria-label="t(`widget.board.${a.label}`)" @click="arrange({ op: 'align', edge: a.edge })" />
    </UTooltip>
    <template v-if="picked.length >= 3">
      <UTooltip :text="t('widget.board.distributeX')">
        <UButton icon="i-lucide-align-horizontal-space-around" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.distributeX')" @click="arrange({ op: 'distribute', axis: 'x' })" />
      </UTooltip>
      <UTooltip :text="t('widget.board.distributeY')">
        <UButton icon="i-lucide-align-vertical-space-around" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.distributeY')" @click="arrange({ op: 'distribute', axis: 'y' })" />
      </UTooltip>
    </template>
    <span class="mx-0.5 h-4 w-px bg-default" />
    <UTooltip :text="t('widget.board.wrapInFrame')">
      <UButton icon="i-lucide-frame" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.wrapInFrame')" @click="wrapInFrame()" />
    </UTooltip>
    <UTooltip v-if="solids.length >= 2" :text="t('widget.board.connectInOrder')">
      <UButton icon="i-lucide-workflow" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.connectInOrder')" @click="connectInOrder()" />
    </UTooltip>
    <UPopover :content="{ side: 'top' }">
      <UTooltip :text="t('widget.board.color')">
        <UButton icon="i-lucide-palette" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.color')" />
      </UTooltip>
      <template #content>
        <div class="flex flex-col gap-1.5 p-2" data-board-tool @pointerdown.stop>
          <div v-if="hasInk" class="flex gap-1">
            <button v-for="c in BOARD_PALETTE" :key="c || 'theme'" type="button" class="size-4 rounded-full border border-default" :style="{ background: c || 'var(--ui-text, #334155)' }" :aria-label="t('widget.board.color')" @click="paint(c, false)" />
          </div>
          <div v-if="hasNotes" class="flex gap-1">
            <button v-for="c in BOARD_NOTE_COLORS" :key="c" type="button" class="size-4 rounded-sm border border-default" :style="{ background: c }" :aria-label="t('widget.board.color')" @click="paint(c, true)" />
          </div>
        </div>
      </template>
    </UPopover>
    <span class="mx-0.5 h-4 w-px bg-default" />
    <UTooltip :text="t('widget.board.toFront')">
      <UButton icon="i-lucide-arrow-up-to-line" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.toFront')" @click="reorderBoardElements(dashboardId, ids, 'front')" />
    </UTooltip>
    <UTooltip :text="t('widget.board.toBack')">
      <UButton icon="i-lucide-arrow-down-to-line" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.toBack')" @click="reorderBoardElements(dashboardId, ids, 'back')" />
    </UTooltip>
    <UTooltip :text="t('widget.board.duplicate')">
      <UButton icon="i-lucide-copy" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.duplicate')" @click="emit('duplicate')" />
    </UTooltip>
    <UTooltip :text="t('widget.board.delete')">
      <UButton icon="i-lucide-trash-2" color="error" variant="ghost" size="xs" square :aria-label="t('widget.board.delete')" @click="remove()" />
    </UTooltip>
  </div>
</template>
