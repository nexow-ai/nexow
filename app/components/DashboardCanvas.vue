<script setup lang="ts">
import type { Dashboard } from '~/composables/useDashboards'

const props = defineProps<{ dashboard: Dashboard }>()

const { updateWidget, removeWidget, addWidget } = useDashboards()

const focusedId = ref<string | null>(null)
</script>

<template>
  <div class="canvas-grid relative h-full w-full overflow-hidden" @pointerdown.self="focusedId = null">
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
      :active="focusedId === w.id"
      @focus="focusedId = w.id"
      @update="updateWidget(props.dashboard.id, w.id, $event)"
      @remove="removeWidget(props.dashboard.id, w.id)"
    />
  </div>
</template>
