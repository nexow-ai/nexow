<script setup lang="ts">
// LibraryRow — one draggable row in the widget library panel. Collapses the two
// near-identical row blocks (open widgets + saved widgets) in
// WidgetLibraryPanel: a grip handle, an inline-editable title, an optional
// subtitle, a hover-revealed rename button, and a slot for the row-specific
// trailing actions (locate; or delete + add a copy).
const props = withDefaults(
  defineProps<{ title: string; subtitle?: string; draggable?: boolean }>(),
  { draggable: true }
)

const emit = defineEmits<{ rename: [value: string]; dragstart: [DragEvent] }>()

const label = ref<{ start: () => void; editing: boolean } | null>(null)
// Suspend dragging while the title is being edited so text selection works.
const canDrag = computed(() => props.draggable && !label.value?.editing)

function startRename() {
  label.value?.start()
}
</script>

<template>
  <div
    :draggable="canDrag"
    class="group flex cursor-grab select-none items-center gap-2 rounded-lg border border-default px-2 py-1.5 active:cursor-grabbing"
    @dragstart="emit('dragstart', $event)"
  >
    <UIcon name="i-lucide-grip-vertical" class="size-3.5 shrink-0 text-dimmed" />
    <div class="min-w-0 flex-1">
      <EditableLabel
        ref="label"
        :model-value="title"
        label-class="block truncate text-sm font-medium text-highlighted"
        @update:model-value="emit('rename', $event)"
      />
      <span v-if="subtitle" class="block truncate text-[11px] text-dimmed">{{ subtitle }}</span>
    </div>
    <div class="flex shrink-0 items-center gap-0.5">
      <UButton
        icon="i-lucide-pencil"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        class="opacity-0 transition-opacity group-hover:opacity-100"
        aria-label="Rename"
        @click="startRename"
      />
      <slot name="actions" />
    </div>
  </div>
</template>
