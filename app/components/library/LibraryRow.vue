<script setup lang="ts">
// LibraryRow — one draggable row in the widget library panel. Collapses the two
// near-identical row blocks (open widgets + saved widgets) in
// WidgetLibraryPanel: a grip handle, an inline-editable title (double-click to
// rename), an optional subtitle, and a slot for the row-specific trailing
// actions (locate; or delete + add a copy).
const props = withDefaults(
  defineProps<{ title: string; subtitle?: string; draggable?: boolean }>(),
  { draggable: true }
)

const emit = defineEmits<{ rename: [value: string]; dragstart: [DragEvent] }>()

const label = ref<{ start: () => void; editing: boolean } | null>(null)
// Suspend dragging while the title is being edited so text selection works.
const canDrag = computed(() => props.draggable && !label.value?.editing)
</script>

<template>
  <div class="group flex select-none items-center gap-1.5 rounded-md border border-default px-1.5 py-1">
    <div
      :draggable="canDrag"
      class="flex shrink-0 cursor-grab items-center active:cursor-grabbing"
      @dragstart="emit('dragstart', $event)"
    >
      <UIcon name="i-lucide-grip-vertical" class="size-3 text-dimmed" />
    </div>
    <div class="min-w-0 flex-1">
      <UiEditableLabel
        ref="label"
        :model-value="title"
        label-class="block truncate text-xs font-medium text-highlighted"
        @update:model-value="emit('rename', $event)"
      />
      <span v-if="subtitle" class="block truncate text-[10px] leading-tight text-dimmed">{{ subtitle }}</span>
    </div>
    <div class="flex shrink-0 items-center gap-0.5">
      <slot name="actions" />
    </div>
  </div>
</template>
