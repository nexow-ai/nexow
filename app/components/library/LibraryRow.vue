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

// Slots: `actions` (trailing in a row, a footer strip in a tile), `media` (a
// custom banner above the item — screens/workspaces pass their layout wireframe,
// which is their only preview) and `footer` (an extra line under the subtitle).
const slots = useSlots()

const label = ref<{ start: () => void; editing: boolean } | null>(null)
// Suspend dragging while the title is being edited so text selection works.
const canDrag = computed(() => props.draggable && !label.value?.editing)

// A tile always has a media block. A #media slot brings its own aspect ratio, so it
// is left to size itself; a thumbnail gets a banner; a bare fallback glyph gets a
// short strip rather than a large empty box.
const mediaHeight = computed(() => (slots.media ? '' : props.preview ? 'h-20' : 'h-10'))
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
    <!-- Media banner. overflow + the radius live on the card so a cover image can
         never poke past its top corners. -->
    <div
      class="relative shrink-0 overflow-hidden border-b border-default bg-elevated"
      :class="[mediaHeight, fresh ? 'lib-thumb-fresh' : '']"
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
      <!-- How far this widget has been taken. It used to be a 9px tint in the corner
           of the banner, which is where the eye goes last — so two cards of the same
           widget read as two unrelated widgets. A filled pill instead: this is the one
           thing distinguishing otherwise identical cards. -->
      <span v-else-if="version && version > 1" class="lib-version-badge">v{{ version }}</span>
    </div>

    <div class="flex min-w-0 flex-1 flex-col px-2 py-1.5">
      <UiEditableLabel
        ref="label"
        :model-value="title"
        :editable="editable"
        label-class="block truncate text-xs font-medium text-highlighted"
        input-class="w-full bg-transparent text-xs font-medium text-highlighted outline-none"
        @update:model-value="emit('rename', $event)"
      />
      <span v-if="subtitle" class="block truncate text-[10px] text-dimmed">{{ subtitle }}</span>
      <slot name="footer" />
      <!-- Actions sit on their own row: at tile width they would crowd the title
           out of a single line, and hover-only overlays hide them on touch. -->
      <div v-if="$slots.actions" class="mt-auto flex flex-wrap items-center justify-end gap-0.5 pt-1">
        <slot name="actions" />
      </div>
    </div>
  </div>

  <!-- Row: the list strip. With a #media slot the strip sits under the banner
       inside one bordered card, which is how a screen/workspace reads as a list. -->
  <div
    v-else
    :draggable="canDrag"
    class="group select-none rounded-lg border border-default"
    :class="slots.media
      ? 'flex flex-col overflow-hidden'
      : 'flex cursor-grab items-center gap-2 px-2 py-1.5 active:cursor-grabbing'"
    @dragstart="emit('dragstart', $event)"
    @dragend="emit('dragend')"
  >
    <div v-if="slots.media" class="shrink-0 border-b border-default">
      <slot name="media" />
    </div>
    <!-- `contents` when there is no banner: the strip's children stay direct
         children of the root, so the plain-row markup is unchanged. -->
    <div :class="slots.media ? 'flex items-center gap-2 px-2 py-1.5' : 'contents'">
      <UIcon
        v-if="!slots.media"
        name="i-lucide-grip-vertical"
        class="size-3.5 shrink-0 text-dimmed"
      />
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
        <!-- Same pill as the tile, sized for the 36px strip thumbnail. -->
        <span v-else-if="version && version > 1" class="lib-version-badge lib-version-badge--sm">v{{ version }}</span>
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
        <slot name="footer" />
      </div>
      <div class="flex shrink-0 items-center gap-0.5">
        <slot name="actions" />
      </div>
    </div>
  </div>
</template>

<style scoped>
/* The version pill on the preview. Filled, not tinted: it is what tells two cards of
   the same widget apart, so it has to survive being glanced at over a busy
   thumbnail — which the previous 9px text on a translucent chip did not. */
.lib-version-badge {
  position: absolute;
  top: 0.25rem;
  right: 0.25rem;
  pointer-events: none;
  border-radius: 0.3rem;
  background: var(--ui-primary);
  padding: 0.05rem 0.3rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.35;
  letter-spacing: -0.01em;
  /* Reads on a light thumbnail and a dark one alike. */
  color: var(--ui-bg);
  box-shadow: 0 1px 3px color-mix(in oklch, black 25%, transparent);
}

/* The row strip's thumbnail is 36px square — the pill keeps its weight but drops to
   the corner it can fit in. */
.lib-version-badge--sm {
  top: auto;
  bottom: 0;
  right: 0;
  border-radius: 0.3rem 0 0 0;
  padding: 0 0.2rem;
  font-size: 9px;
  box-shadow: none;
}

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
