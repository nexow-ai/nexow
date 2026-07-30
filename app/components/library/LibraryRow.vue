<script setup lang="ts">
// LibraryRow — one item in the widgets panel, in either of the two shapes every
// tab switches between (see useLibraryLayout):
//
//   layout="row"   a list strip: grip, small preview, inline-editable title,
//                  subtitle, trailing #actions. What a narrow panel shows.
//   layout="tile"  a card cell: a media banner (thumbnail, #media slot, or the
//                  fallback icon) over the title, subtitle and the same
//                  #actions on their own footer row. What a wide panel shows.
//
// Both shapes carry the same props, slots and events, so a tab only swaps the
// container class and passes `layout` down — nothing else changes per shape.
const props = withDefaults(
  defineProps<{
    title: string
    subtitle?: string
    draggable?: boolean
    /** Show a rendered-preview thumbnail slot (widget rows only, not groups/links). */
    preview?: boolean
    thumbnail?: string
    /** Version count — rendered as a small "vN" badge on the preview when > 1. */
    version?: number
    /** The preview was just (re)captured — pulse it so the update is perceptible. */
    fresh?: boolean
    /** Glyph shown when there is no thumbnail (each tab passes its own). */
    icon?: string
    /** Short corner label on the media block (e.g. the library's DRAFT marker). */
    badge?: string
    /** Colour class for `badge` (defaults to the same primary as the vN badge). */
    badgeClass?: string
    /** Card cell for a multi-column grid, or list strip. See useLibraryLayout. */
    layout?: 'row' | 'tile'
    /** Suspend inline renaming (e.g. while the Library tab is in selection mode). */
    editable?: boolean
  }>(),
  {
    draggable: true,
    preview: false,
    icon: 'i-lucide-layout-dashboard',
    badgeClass: 'text-primary',
    layout: 'row',
    editable: true
  }
)

const emit = defineEmits<{ rename: [value: string]; dragstart: [DragEvent]; dragend: [] }>()

// Slots: `actions` (inline in a row, a footer strip in a tile) and `media`
// (replaces the tile's banner — screens/workspaces pass their layout wireframe).
const slots = useSlots()

const label = ref<{ start: () => void; editing: boolean } | null>(null)
// Suspend dragging while the title is being edited so text selection works.
const canDrag = computed(() => props.draggable && !label.value?.editing)

// A tile always has a media block; without a thumbnail or a #media slot it is just
// the fallback glyph, so it gets a shorter banner rather than a large empty box.
const tallMedia = computed(() => !!slots.media || props.preview)
</script>

<template>
  <!-- Tile: a card cell for the panel's multi-column grids. -->
  <div
    v-if="layout === 'tile'"
    :draggable="canDrag"
    class="group flex select-none flex-col overflow-hidden rounded-lg border border-default"
    :class="draggable ? 'cursor-grab active:cursor-grabbing' : ''"
    @dragstart="emit('dragstart', $event)"
    @dragend="emit('dragend')"
  >
    <!-- Media banner. overflow + the top radius live here so a cover image can
         never poke past the card's corners. -->
    <div
      class="relative shrink-0 overflow-hidden border-b border-default bg-elevated"
      :class="[tallMedia ? 'h-20' : 'h-10', fresh ? 'lib-thumb-fresh' : '']"
    >
      <slot name="media">
        <img
          v-if="thumbnail"
          :src="thumbnail"
          :alt="title"
          class="size-full object-cover"
          draggable="false"
        >
        <div v-else class="flex size-full items-center justify-center">
          <UIcon :name="icon" class="size-5 text-dimmed" />
        </div>
      </slot>
      <span
        v-if="badge"
        class="pointer-events-none absolute bottom-0 right-0 rounded-tl-md bg-elevated/90 px-1 text-[9px] font-semibold leading-tight"
        :class="badgeClass"
      >{{ badge }}</span>
      <span
        v-else-if="version && version > 1"
        class="pointer-events-none absolute bottom-0 right-0 rounded-tl-md bg-elevated/90 px-1 text-[9px] font-semibold leading-tight text-primary"
      >v{{ version }}</span>
    </div>

    <div class="flex min-w-0 flex-1 flex-col gap-0.5 px-2 py-1.5">
      <UiEditableLabel
        ref="label"
        :model-value="title"
        :editable="editable"
        label-class="block truncate text-xs font-medium text-highlighted"
        input-class="w-full bg-transparent text-xs font-medium text-highlighted outline-none"
        @update:model-value="emit('rename', $event)"
      />
      <span v-if="subtitle" class="block truncate text-[10px] text-dimmed">{{ subtitle }}</span>
      <div v-if="$slots.actions" class="mt-auto flex flex-wrap items-center justify-end gap-0.5 pt-1">
        <slot name="actions" />
      </div>
    </div>
  </div>

  <!-- Row: the list strip. -->
  <div
    v-else
    :draggable="canDrag"
    class="group flex cursor-grab select-none items-center gap-2 rounded-lg border border-default px-2 py-1.5 active:cursor-grabbing"
    @dragstart="emit('dragstart', $event)"
    @dragend="emit('dragend')"
  >
    <UIcon name="i-lucide-grip-vertical" class="size-3.5 shrink-0 text-dimmed" />
    <!-- Rendered preview from the widget's latest codegen (falls back to an icon). -->
    <div
      v-if="preview"
      class="relative flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-default bg-elevated"
      :class="fresh ? 'lib-thumb-fresh' : ''"
    >
      <img
        v-if="thumbnail"
        :src="thumbnail"
        :alt="title"
        class="size-full object-cover"
        draggable="false"
      >
      <UIcon v-else :name="icon" class="size-4 text-dimmed" />
      <!-- vN badge: how many versions this widget has (git-style history depth). -->
      <span
        v-if="badge"
        class="pointer-events-none absolute bottom-0 right-0 rounded-tl-md bg-elevated/90 px-1 text-[9px] font-semibold leading-tight"
        :class="badgeClass"
      >{{ badge }}</span>
      <span
        v-else-if="version && version > 1"
        class="pointer-events-none absolute bottom-0 right-0 rounded-tl-md bg-elevated/90 px-1 text-[9px] font-semibold leading-tight text-primary"
      >v{{ version }}</span>
    </div>
    <div class="min-w-0 flex-1">
      <UiEditableLabel
        ref="label"
        :model-value="title"
        :editable="editable"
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

<style scoped>
/* A freshly (re)captured preview pulses a primary ring so a new version's
   thumbnail update is perceptible in the panel. */
.lib-thumb-fresh {
  animation: lib-thumb-pulse 1.4s ease-out 2;
}

@keyframes lib-thumb-pulse {
  0% {
    box-shadow: 0 0 0 0 color-mix(in oklch, var(--ui-primary) 55%, transparent);
  }
  70% {
    box-shadow: 0 0 0 5px color-mix(in oklch, var(--ui-primary) 0%, transparent);
  }
  100% {
    box-shadow: 0 0 0 0 color-mix(in oklch, var(--ui-primary) 0%, transparent);
  }
}

@media (prefers-reduced-motion: reduce) {
  .lib-thumb-fresh {
    animation: none;
  }
}
</style>
