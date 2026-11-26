<script setup lang="ts">
// The bar over a multi-selection of board elements: align, distribute, restack,
// duplicate, delete — each one undo step. Alignment reuses the copilot's pure arrange
// planner (planArrange), so a hand alignment and a spoken one are the same move.
// Counter-scaled against the canvas zoom so it stays readable at 10%.
import type { BoardElement } from '~/utils/dashboard/boardElement'
import { planArrange, screenBoxes } from '~/copilot/canvasArrange'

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
