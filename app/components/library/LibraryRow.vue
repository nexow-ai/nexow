<script setup lang="ts">
// LibraryRow — one item in the widgets panel. ONE shape, used by every tab:
//
//   [lead] [28px thumb] [title ........] [meta] [vN | badge] [age] [actions]
//
// Why a single dense line everywhere. The panel used to switch each item between
// a list strip and a card cell on the panel's width (the old useLibraryLayout
// row ⇄ tile rule). A card bets the item's recall on its media banner, and that
// bet only pays when there IS a capture: a saved widget with no thumbnail
// rendered an 80px grey box with a glyph in it, so a wide panel became six empty
// frames where a list would have shown twenty items. It also meant the six tabs
// of one panel never looked like one panel — the Library tab had already been
// pinned to the line, so scanning from Library to Screens changed the rules.
//
// The line spends no vertical space on a preview that may not exist and puts the
// one that does behind its thumbnail (click, not hover, so touch can reach it),
// so an item costs 36px whether or not it was captured, and every tab reads the
// same way.
const props = withDefaults(
  defineProps<{
    title: string
    /** The right-hand stamp column — sized for a measurement ("6m", "12"). */
    subtitle?: string
    /** Long form of `subtitle`, shown on hover. The column abbreviates hard to stay
     *  narrow ("6m"), so the full phrase has to live somewhere. */
    subtitleHint?: string
    /** The middle column: what this item IS ("3 widgets · mosaic", "Feed → Chart").
     *  Shrinks and truncates before the title does — the title is what the list is
     *  scanned by. Tabs with something richer than a phrase use the #meta slot. */
    meta?: string
    /** Long form of `meta`, shown on hover, for when the column has truncated. */
    metaHint?: string
    draggable?: boolean
    thumbnail?: string
    /** Version count — rendered as a small "vN" chip when > 1. */
    version?: number
    /** The preview was just (re)captured — pulse it so the update is perceptible. */
    fresh?: boolean
    /** Glyph shown when there is neither a thumbnail nor a #thumb slot. */
    icon?: string
    /** Short word in the chip column instead of a version (e.g. DRAFT). */
    badge?: string
    /** Colour class for `badge` (defaults to the same primary as the vN chip). */
    badgeClass?: string
    /** Suspend inline renaming (e.g. while the Library tab is in selection mode). */
    editable?: boolean
    /** Ticked in a bulk-selection mode — it outranks the hover tint. */
    selected?: boolean
  }>(),
  {
    draggable: true,
    icon: 'i-lucide-layout-dashboard',
    badgeClass: 'text-primary',
    editable: true
  }
)

const emit = defineEmits<{ rename: [value: string]; dragstart: [DragEvent]; dragend: [] }>()

// Slots: `lead` (before the thumbnail — the Library's disclosure chevron),
// `thumb` (what goes in the 28px box: a screen's wireframe, a site's favicon),
// `preview` (what the popover enlarges, when it isn't a `thumbnail`), `meta` (a
// column between the title and the chips, for anything richer than the `meta`
// prop's phrase) and `actions` (trailing).
//
// The template reads `$slots.preview` inline rather than through a computed: a
// tab can grow that slot AFTER the first render (an embed's site is only known
// once the runtime resolves it), and the slots object is not reactive — a
// computed over it would answer "no preview" forever.
const label = ref<{ start: () => void; editing: boolean } | null>(null)
// Suspend dragging while the title is being edited so text selection works.
const canDrag = computed(() => props.draggable && !label.value?.editing)

// Where the preview opens. Beside the line rather than over it, so the row it
// belongs to stays readable; floating-ui flips it when the panel is docked
// against that edge.
const previewContent = { side: 'right' as const, align: 'center' as const, sideOffset: 10 }
</script>

<template>
  <!-- Borderless: 20 hairline boxes stacked read as a grid of cells to escape
       from, where a hover tint reads as a list to scan. -->
  <div
    :draggable="canDrag"
    class="lib-line group flex select-none items-center gap-1.5 rounded-md py-1 pl-0.5 pr-1"
    :class="[draggable ? 'cursor-grab active:cursor-grabbing' : '', selected ? 'lib-line--selected' : '']"
    @dragstart="emit('dragstart', $event)"
    @dragend="emit('dragend')"
  >
    <slot name="lead" />

    <!-- The thumbnail doubles as the button that opens the full preview, which is
         what buys back the space a media banner used to take. On click rather
         than on hover: a hover card is unreachable by touch, and an image that
         enlarges only if you rest on it is an image most people never see.
         `.stop` because in a selection mode a click on the line means "tick this"
         — asking to see an item must not also pick it. -->
    <UPopover
      v-if="thumbnail || $slots.preview"
      :content="previewContent"
      :ui="{ content: 'overflow-hidden p-0' }"
    >
      <button
        type="button"
        class="lib-line__thumb cursor-zoom-in"
        :class="fresh ? 'lib-thumb-fresh' : ''"
        :aria-label="$t('library.showPreview', { title })"
        @click.stop
      >
        <slot name="thumb">
          <img :src="thumbnail" :alt="title" class="size-full object-cover" draggable="false">
        </slot>
      </button>

      <template #content>
        <div class="w-72">
          <slot name="preview">
            <img :src="thumbnail" :alt="title" class="block max-h-72 w-full object-cover" draggable="false">
          </slot>
          <p class="truncate border-t border-default px-2 py-1 text-[11px] text-muted">{{ title }}</p>
        </div>
      </template>
    </UPopover>
    <div v-else class="lib-line__thumb" :class="fresh ? 'lib-thumb-fresh' : ''">
      <slot name="thumb">
        <UIcon :name="icon" class="size-3.5 text-dimmed" />
      </slot>
    </div>

    <UiEditableLabel
      ref="label"
      :model-value="title"
      :editable="editable"
      class="min-w-0 flex-1"
      label-class="block truncate text-[13px] font-medium text-highlighted"
      input-class="w-full bg-transparent text-[13px] font-medium text-highlighted outline-none"
      @update:model-value="emit('rename', $event)"
    />

    <span
      v-if="meta"
      class="min-w-0 max-w-[50%] shrink truncate text-[11px] text-dimmed"
      :title="metaHint || meta"
    >{{ meta }}</span>
    <slot name="meta" />

    <span v-if="badge" class="lib-line__badge" :class="badgeClass">{{ badge }}</span>
    <span v-else-if="version && version > 1" class="lib-line__version">v{{ version }}</span>

    <span v-if="subtitle" class="lib-line__stamp" :title="subtitleHint">{{ subtitle }}</span>

    <div class="flex shrink-0 items-center gap-0.5">
      <slot name="actions" />
    </div>
  </div>
</template>

<style scoped>
/* A scannable line, not a card. The only rest-state chrome is the hover tint:
   with 20 of these stacked, per-item borders turn the list into a wall of boxes
   and the eye stops travelling down it. */
.lib-line {
  transition: background-color 0.12s;
}

.lib-line:hover {
  background: color-mix(in oklch, var(--ui-bg-elevated) 60%, transparent);
}

/* Ticked in selection mode. Declared after the hover rule and matching it on
   specificity, so pointing at a selected line does not wash the tick away. */
.lib-line--selected,
.lib-line--selected:hover {
  background: color-mix(in oklch, var(--ui-primary) 13%, transparent);
}

/* 28px: big enough to recognise a captured widget at a glance and to be a
   comfortable click target for the full-size preview, small enough that the line
   stays 36px. */
.lib-line__thumb {
  position: relative;
  display: flex;
  height: 1.75rem;
  width: 1.75rem;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 0.3rem;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-elevated);
  transition: border-color 0.12s;
}

/* Only the clickable one reacts — a thumbnail with nothing behind it must not
   advertise a preview that does not exist. */
button.lib-line__thumb:hover,
button.lib-line__thumb[data-state='open'] {
  border-color: var(--ui-primary);
}

button.lib-line__thumb:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: 1px;
}

/* How deep this item's history goes, as a quiet tinted chip — it is a column,
   not an alert. */
.lib-line__version {
  flex-shrink: 0;
  border-radius: 0.25rem;
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  padding: 0 0.3rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  font-weight: 650;
  line-height: 1.5;
  color: var(--ui-primary);
}

/* The age column. Right-aligned on a floor wide enough for "13m"/"3d": ragged
   timestamps down the right edge are most of what makes a dense list look
   unfinished, and tabular figures keep the digits from dancing between rows. */
.lib-line__stamp {
  min-width: 2.1rem;
  flex-shrink: 0;
  text-align: right;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-dimmed);
}

/* Same column, for entries that carry a word instead of a version (DRAFT). */
.lib-line__badge {
  flex-shrink: 0;
  border-radius: 0.25rem;
  background: var(--ui-bg-elevated);
  padding: 0 0.3rem;
  font-size: 9.5px;
  font-weight: 650;
  line-height: 1.55;
  text-transform: uppercase;
  letter-spacing: 0.02em;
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
