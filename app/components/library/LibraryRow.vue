<script setup lang="ts">
// LibraryRow — one item in the widgets panel, in one of three shapes (see
// useLibraryLayout):
//
//   layout="phone" a WIDGET: the 9:16 phone card every widget gallery wears
//                  (Discover, the Store, the profile — main.css → "Phone cards").
//                  The capture fills it, fitted over a blur of itself; no capture
//                  gets generated art and the widget's glyph. Title, meta and the
//                  #actions sit on the frosted glass at the bottom. The Library
//                  and On canvas tabs use it at every panel width.
//
// Screens, workspaces and groups are not one widget, so they keep the two shapes
// their tabs switch between on the panel's width:
//
//   layout="row"   a dense line:
//                  [lead] [28px thumb] [title ........] [meta] [vN | badge] [age] [actions]
//                  What a slim panel shows. An item costs 36px whether or not it
//                  was captured — the preview lives behind the thumbnail (click,
//                  not hover, so touch can reach it).
//   layout="tile"  a card cell: a media banner (thumbnail, #thumb slot, or a
//                  short glyph strip) over the title, meta and the same #actions
//                  on their own footer row. What a wide panel shows.
//
// A tile without a capture is a SHORT glyph strip, not an 80px empty frame — that
// is what keeps a wide panel of uncaptured widgets a library rather than six grey
// boxes. Both shapes carry the same props, slots and events, so a tab only swaps
// the container class and passes `layout` down.

const props = withDefaults(
  defineProps<{
    title: string
    /** The right-hand stamp column — sized for a measurement ("6m", "12"). */
    subtitle?: string
    /** Long form of `subtitle`, shown on hover. The column abbreviates hard to stay
     *  narrow ("6m"), so the full phrase has to live somewhere. A tile has the
     *  room to print this instead of the abbreviation. */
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
    /** Phone card (a widget), card cell for a multi-column grid, or list strip.
     *  See useLibraryLayout. */
    layout?: 'row' | 'tile' | 'phone'
    /** Suspend inline renaming (e.g. while the Library tab is in selection mode). */
    editable?: boolean
    /** Ticked in a bulk-selection mode — it outranks the hover tint. */
    selected?: boolean
  }>(),
  {
    draggable: true,
    icon: 'i-lucide-layout-dashboard',
    badgeClass: 'text-primary',
    layout: 'row',
    editable: true
  }
)

const emit = defineEmits<{ rename: [value: string]; dragstart: [DragEvent]; dragend: [] }>()

// Slots: `lead` (before the thumbnail on a line, over the banner on a card —
// the Library's disclosure chevron), `thumb` (the 28px box / the card banner:
// a screen's wireframe, a site's favicon), `preview` (what the popover
// enlarges, when it isn't a `thumbnail`), `meta` (a column between the title
// and the chips on a line, a line under the title on a card) and `actions`
// (trailing on a line, a footer strip on a card).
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
  <!-- Phone: a widget as the 9:16 card every widget gallery wears. -->
  <div
    v-if="layout === 'phone'"
    :draggable="canDrag"
    class="lib-phone phone-card group relative aspect-[9/16] w-full min-w-0 select-none overflow-hidden rounded-2xl bg-elevated"
    :class="[
      draggable ? 'cursor-grab active:cursor-grabbing' : '',
      selected ? 'lib-phone--selected' : '',
      fresh ? 'lib-thumb-fresh' : ''
    ]"
    data-testid="library-phone-card"
    @dragstart="emit('dragstart', $event)"
    @dragend="emit('dragend')"
  >
    <!-- The picture. A capture is not ours to crop: fitted over a blur of itself. -->
    <template v-if="thumbnail">
      <img
        :src="thumbnail"
        alt=""
        aria-hidden="true"
        class="phone-backdrop pointer-events-none absolute inset-0 size-full object-cover"
        draggable="false"
      >
      <img
        :src="thumbnail"
        :alt="title"
        class="pointer-events-none absolute inset-0 size-full object-contain"
        draggable="false"
      >
    </template>
    <!-- No capture: generated art and the widget's glyph (an embed: the site's mark,
         which opens the site's preview — its capture would be a blank sandbox). -->
    <div
      v-else
      class="lib-phone__still absolute inset-0 flex items-center justify-center pb-10"
      data-testid="library-phone-art"
    >
      <span class="lib-phone__light" aria-hidden="true" />
      <UPopover
        v-if="$slots.preview"
        :content="previewContent"
        :ui="{ content: 'overflow-hidden p-0' }"
      >
        <button
          type="button"
          class="lib-phone__mark lib-phone__site cursor-zoom-in"
          :aria-label="$t('library.showPreview', { title })"
          @click.stop
        >
          <slot name="thumb">
            <UIcon :name="icon" class="size-7 text-white" />
          </slot>
        </button>
        <template #content>
          <div class="w-72">
            <slot name="preview" />
            <p class="truncate border-t border-default px-2 py-1 text-[11px] text-muted">{{ title }}</p>
          </div>
        </template>
      </UPopover>
      <span v-else class="lib-phone__mark">
        <slot name="thumb">
          <UIcon :name="icon" class="size-7 text-white" />
        </slot>
      </span>
    </div>

    <!-- Top corners: the family disclosure, and the vN / DRAFT chip. -->
    <div v-if="$slots.lead" class="lib-phone__lead absolute left-1.5 top-1.5 z-[2]" @click.stop>
      <slot name="lead" />
    </div>
    <!-- The badge's colour rides an inner span: .phone-badge paints its own text white. -->
    <span v-if="badge" class="phone-badge pointer-events-none absolute right-1.5 top-1.5 z-[2] uppercase">
      <span :class="badgeClass">{{ badge }}</span>
    </span>
    <span
      v-else-if="version && version > 1"
      class="phone-badge phone-badge--primary pointer-events-none absolute right-1.5 top-1.5 z-[2] font-mono"
    >v{{ version }}</span>

    <!-- The glass: the name (renames in place), what it is, and the actions. -->
    <div class="phone-glass absolute inset-x-1.5 bottom-1.5 z-[2] flex flex-col gap-0.5 rounded-xl p-2 text-white">
      <UiEditableLabel
        ref="label"
        :model-value="title"
        :editable="editable"
        class="min-w-0"
        data-library-label
        label-class="block truncate text-xs font-semibold text-white drop-shadow-sm"
        input-class="w-full bg-transparent text-xs font-semibold text-white outline-none"
        @update:model-value="emit('rename', $event)"
      />
      <span
        v-if="subtitle"
        class="block truncate text-[10px] text-white/65"
        :title="subtitleHint || subtitle"
      >{{ subtitleHint || subtitle }}</span>
      <span
        v-if="meta"
        class="block truncate text-[10px] text-white/65"
        :title="metaHint || meta"
      >{{ meta }}</span>
      <div v-if="$slots.meta" class="lib-phone__meta min-w-0">
        <slot name="meta" />
      </div>
      <div v-if="$slots.actions" class="lib-phone__actions mt-0.5 flex flex-wrap items-center justify-end gap-0.5">
        <slot name="actions" />
      </div>
    </div>
  </div>

  <!-- Tile: a card cell for the panel's multi-column grids. -->
  <div
    v-else-if="layout === 'tile'"
    :draggable="canDrag"
    class="lib-tile group flex select-none flex-col overflow-hidden rounded-lg border border-default"
    :class="[draggable ? 'cursor-grab active:cursor-grabbing' : '', selected ? 'lib-tile--selected' : '']"
    @dragstart="emit('dragstart', $event)"
    @dragend="emit('dragend')"
  >
    <!-- Media banner. A capture or a #thumb (wireframe, site mark) gets a real
         banner; a bare glyph gets a short strip so an uncaptured widget is not
         an 80px empty frame. overflow + the radius live on the card so a cover
         image can never poke past its top corners. -->
    <div
      class="lib-tile__media relative shrink-0 overflow-hidden border-b border-default bg-elevated"
      :class="[thumbnail || $slots.thumb ? 'h-20' : 'h-10', fresh ? 'lib-thumb-fresh' : '']"
    >
      <!-- Family disclosure sits on the banner, not in the title row — a card
           has no leading column to park it in. `.stop` so opening the family
           does not also open the preview. -->
      <div v-if="$slots.lead" class="absolute left-0.5 top-0.5 z-10" @click.stop>
        <slot name="lead" />
      </div>

      <UPopover
        v-if="thumbnail || $slots.preview"
        :content="previewContent"
        :ui="{ content: 'overflow-hidden p-0' }"
      >
        <button
          type="button"
          class="lib-tile__thumb size-full cursor-zoom-in"
          :aria-label="$t('library.showPreview', { title })"
          @click.stop
        >
          <slot name="thumb">
            <img v-if="thumbnail" :src="thumbnail" :alt="title" class="size-full object-cover" draggable="false">
            <UIcon v-else :name="icon" class="size-5 text-dimmed" />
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
      <div v-else class="flex size-full items-center justify-center">
        <slot name="thumb">
          <UIcon :name="icon" class="size-5 text-dimmed" />
        </slot>
      </div>

      <span v-if="badge" class="lib-tile__chip" :class="badgeClass">{{ badge }}</span>
      <span v-else-if="version && version > 1" class="lib-tile__chip lib-tile__chip--version">v{{ version }}</span>
    </div>

    <div class="flex min-w-0 flex-1 flex-col gap-0.5 px-2 py-1.5">
      <UiEditableLabel
        ref="label"
        :model-value="title"
        :editable="editable"
        class="min-w-0"
        label-class="block truncate text-xs font-medium text-highlighted"
        input-class="w-full bg-transparent text-xs font-medium text-highlighted outline-none"
        @update:model-value="emit('rename', $event)"
      />
      <span
        v-if="subtitle"
        class="block truncate text-[10px] text-dimmed"
        :title="subtitleHint || subtitle"
      >{{ subtitleHint || subtitle }}</span>
      <span
        v-if="meta"
        class="block truncate text-[10px] text-dimmed"
        :title="metaHint || meta"
      >{{ meta }}</span>
      <slot name="meta" />
      <div v-if="$slots.actions" class="mt-auto flex flex-wrap items-center justify-end gap-0.5 pt-1">
        <slot name="actions" />
      </div>
    </div>
  </div>

  <!-- Row: the list strip. Borderless: 20 hairline boxes stacked read as a grid
       of cells to escape from, where a hover tint reads as a list to scan. -->
  <div
    v-else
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
/* ── Phone ───────────────────────────────────────────────────────────────── */
/* The card, glass and badges are the shared phone card (main.css → "Phone cards").
   Its rim is a box-shadow there, so ring utilities can't draw over it: the rim
   states live here. */
.lib-phone {
  box-shadow: 0 0 0 1px var(--ui-border);
}

.lib-phone:hover {
  box-shadow:
    0 0 0 1px var(--ui-border-accented),
    0 10px 24px -12px rgb(0 0 0 / 0.45);
}

.lib-phone.lib-phone--selected,
.lib-phone.lib-phone--selected:hover {
  box-shadow:
    0 0 0 2px var(--ui-primary),
    0 10px 24px -12px color-mix(in oklch, var(--ui-primary) 45%, transparent);
}

.lib-phone__light {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(70% 55% at 22% 12%, rgb(255 255 255 / 0.28), transparent 70%),
    radial-gradient(60% 50% at 88% 100%, rgb(0 0 0 / 0.22), transparent 70%);
}

/* The glyph (or a site's mark) in a frosted disc over the generated art. */
/* No capture: the theme's own surface and a tinted mark, not a generated gradient —
   a library of rainbow placeholders was the loudest thing in the panel. */
.lib-phone__still {
  background:
    radial-gradient(70% 50% at 50% 35%, color-mix(in oklch, var(--ui-primary) 12%, transparent), transparent 70%),
    var(--ui-bg-elevated);
}

.lib-phone__still .lib-phone__light {
  display: none;
}

.lib-phone__still .lib-phone__mark {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 25%, transparent);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
}

.lib-phone__still .lib-phone__mark :deep(.text-white) {
  color: var(--ui-primary);
}

.lib-phone__mark {
  position: relative;
  display: flex;
  width: 3.5rem;
  height: 3.5rem;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 9999px;
  color: white;
  background: rgb(255 255 255 / 0.18);
  box-shadow:
    inset 0 0 0 1px rgb(255 255 255 / 0.35),
    0 12px 24px -10px rgb(0 0 0 / 0.45);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
}

button.lib-phone__mark:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}

/* The disclosure chevron on the picture: a dark pill, like the badges. */
.lib-phone__lead :deep(button) {
  border-radius: 9999px;
  color: white;
  background: rgb(0 0 0 / 0.45);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}

/* The tabs hand their usual meta and buttons (text-dimmed, neutral ghost); on the
   dark glass they read white. */
.lib-phone__meta :deep(*) {
  color: rgb(255 255 255 / 0.65);
}

.lib-phone__actions :deep(button) {
  color: rgb(255 255 255 / 0.9);
}

.lib-phone__actions :deep(button:hover) {
  background: rgb(255 255 255 / 0.16);
}

/* The main action keeps its own primary fill on the glass. */
.lib-phone__actions :deep(button.bg-primary),
.lib-phone__actions :deep(button.bg-primary:hover) {
  color: var(--ui-bg);
  background: var(--ui-primary);
}

/* Secondary buttons fade in with the pointer (always there on touch), but keep their
   box so nothing shifts under the cursor on approach. */
.lib-phone__actions :deep(.lib-card-secondary) {
  opacity: 0;
  transition: opacity 0.15s ease;
}

.lib-phone:hover .lib-phone__actions :deep(.lib-card-secondary),
.lib-phone:focus-within .lib-phone__actions :deep(.lib-card-secondary) {
  opacity: 1;
}

@media (pointer: coarse) {
  .lib-phone__actions :deep(.lib-card-secondary) {
    opacity: 1;
  }
}

/* ── Tile ────────────────────────────────────────────────────────────────── */
.lib-tile {
  transition: border-color 0.12s, background-color 0.12s;
}

.lib-tile:hover {
  border-color: color-mix(in oklch, var(--ui-border) 40%, var(--ui-primary));
}

.lib-tile--selected,
.lib-tile--selected:hover {
  border-color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 8%, transparent);
}

/* Filled chip on the banner: it is what tells two cards of the same widget
   apart, so it has to survive being glanced at over a busy thumbnail. */
.lib-tile__chip {
  position: absolute;
  right: 0.25rem;
  top: 0.25rem;
  pointer-events: none;
  border-radius: 0.3rem;
  background: var(--ui-bg-elevated);
  padding: 0.05rem 0.3rem;
  font-size: 9.5px;
  font-weight: 650;
  line-height: 1.35;
  text-transform: uppercase;
  letter-spacing: 0.02em;
}

.lib-tile__chip--version {
  background: var(--ui-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-weight: 700;
  text-transform: none;
  color: var(--ui-bg);
  box-shadow: 0 1px 3px color-mix(in oklch, black 25%, transparent);
}

button.lib-tile__thumb:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}

/* ── Row ─────────────────────────────────────────────────────────────────── */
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

/* The fresh-preview pulse (.lib-thumb-fresh) is shared with the screen cards: main.css. */
</style>
