<script setup lang="ts">
import type { Dashboard } from '~/composables/useDashboards'

const props = defineProps<{ dashboard: Dashboard }>()

const { updateWidget, removeWidget, addWidget, setCanvasSize } = useDashboards()

const focusedId = ref<string | null>(null)

const canvasEl = ref<HTMLElement | null>(null)
// Live canvas size; widgets derive their pixel geometry from these + fractions,
// so they scale proportionally whenever the screen resizes.
const size = ref({ w: 0, h: 0 })

function measure() {
  const el = canvasEl.value
  if (!el) return
  size.value = { w: el.clientWidth, h: el.clientHeight }
  setCanvasSize(el.clientWidth, el.clientHeight)
}

let observer: ResizeObserver | null = null

onMounted(() => {
  measure()
  if (canvasEl.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => measure())
    observer.observe(canvasEl.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <div
    ref="canvasEl"
    class="canvas-grid relative h-full w-full overflow-hidden"
    @pointerdown.self="focusedId = null"
  >
    <!-- Empty state -->
    <div
      v-if="!props.dashboard.widgets.length"
      class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-center"
    >
      <UIcon name="i-lucide-layout-dashboard" class="size-10 text-dimmed" />
      <p class="text-sm text-muted">This screen is empty</p>
      <UButton
        class="pointer-events-auto"
        icon="i-lucide-plus"
        size="sm"
        variant="soft"
        label="Add a widget"
        @click="addWidget(props.dashboard.id)"
      />
    </div>

    <WidgetBox
      v-for="w in props.dashboard.widgets"
      :key="w.id"
      :widget="w"
      :siblings="props.dashboard.widgets"
      :canvas-w="size.w"
      :canvas-h="size.h"
      :active="focusedId === w.id"
      @focus="focusedId = w.id"
      @update="updateWidget(props.dashboard.id, w.id, $event)"
      @update-many="$event.forEach((u) => updateWidget(props.dashboard.id, u.id, u.patch))"
      @remove="removeWidget(props.dashboard.id, w.id)"
    />
  </div>
</template>
