<script setup lang="ts">
// Skeletons for example widgets that are ON this screen but whose box has not mounted
// yet — the second half of the "Add screens" loader (see ~/onboarding/exampleSeedProgress).
//
// Each one sits at the exact rect its box will take (same fractions × canvas size, or
// the reflow rect on a stacking canvas), and goes away when THAT box mounts: WidgetBox
// reports its own mount, so the handoff is skeleton → box with its boot poster, with no
// frame of bare canvas in between and no dependence on when the seeding promise settled.
//
// Derived from the widgets the canvas actually holds: a workspace that failed, was
// skipped or was undone has no widgets here, so it cannot leave a skeleton behind.
//
// Lives inside the canvas's scroll content (it shares the boxes' coordinate space) and
// reads the geometry from the canvas context like the boxes do.
import type { Widget } from '~/composables/widgets/useDashboards'
import { seedSkeletonRects } from '~/onboarding/exampleSeedProgress'

const props = defineProps<{ widgets: Widget[] }>()

const { t } = useI18n({ useScope: 'global' })
const { progress } = useExampleSeedProgress()
const { size, reflow, reflowRects } = useCanvasContext()

const rects = computed(() =>
  seedSkeletonRects(
    props.widgets,
    progress.value.pendingWidgetIds,
    size.value,
    reflow.value ? reflowRects.value : null
  )
)
</script>

<template>
  <div v-if="rects.length" data-seed-skeletons role="status" aria-busy="true" :aria-label="t('common.loading')">
    <div
      v-for="rect in rects"
      :key="rect.id"
      :data-seed-skeleton="rect.id"
      aria-hidden="true"
      class="pointer-events-none absolute"
      :style="{ left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` }"
    >
      <!-- The widget shell's own frame, so the box that replaces it lands on its outline. -->
      <div
        class="flex size-full flex-col gap-3 overflow-hidden border border-default bg-elevated/70 p-3 shadow-sm"
        style="border-radius: var(--nexow-widget-radius, 0.75rem)"
      >
        <USkeleton class="h-3.5 w-2/5 shrink-0 rounded-full motion-reduce:animate-none" />
        <USkeleton class="min-h-0 w-full flex-1 rounded-lg motion-reduce:animate-none" />
      </div>
    </div>
  </div>
</template>
