<script setup lang="ts">
// LibraryRow — one draggable row in the widget library panel. Collapses the two
// near-identical row blocks (open widgets + saved widgets) in
// WidgetLibraryPanel: a grip handle, an inline-editable title (double-click to
// rename), an optional subtitle, and a slot for the row-specific trailing
// actions (locate; or delete + add a copy).
const props = withDefaults(
  defineProps<{
    title: string
    subtitle?: string
    draggable?: boolean
    /** Show a rendered-preview thumbnail slot (widget rows only, not groups/links). */
    preview?: boolean
    thumbnail?: string
  }>(),
  { draggable: true, preview: false }
)

const emit = defineEmits<{ rename: [value: string]; dragstart: [DragEvent]; dragend: [] }>()

const label = ref<{ start: () => void; editing: boolean } | null>(null)
// Suspend dragging while the title is being edited so text selection works.
const canDrag = computed(() => props.draggable && !label.value?.editing)
</script>

<template>
  <div
    :draggable="canDrag"
    class="group flex cursor-grab select-none items-center gap-2 rounded-lg border border-default px-2 py-1.5 active:cursor-grabbing"
    @dragstart="emit('dragstart', $event)"
    @dragend="emit('dragend')"
  >
    <UIcon name="i-lucide-grip-vertical" class="size-3.5 shrink-0 text-dimmed" />
    <!-- Rendered preview from the widget's latest codegen (falls back to an icon). -->
    <div
      v-if="preview"
      class="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-default bg-elevated"
    >
      <img
        v-if="thumbnail"
        :src="thumbnail"
        :alt="title"
        class="size-full object-cover"
        draggable="false"
      >
      <UIcon v-else name="i-lucide-layout-dashboard" class="size-4 text-dimmed" />
    </div>
    <div class="min-w-0 flex-1">
      <UiEditableLabel
        ref="label"
        :model-value="title"
        label-class="block truncate text-sm font-medium text-highlighted"
        @update:model-value="emit('rename', $event)"
      />
      <span v-if="subtitle" class="block truncate text-[11px] text-dimmed">{{ subtitle }}</span>
    </div>
    <div class="flex shrink-0 items-center gap-0.5">
      <slot name="actions" />
    </div>
  </div>
</template>
