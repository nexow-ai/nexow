<script setup lang="ts">
// LibraryScreenCard — one screen in the widgets panel's Screens tab: a 16:10 picture
// card, the landscape sibling of the widgets' phone cards (main.css → "Phone cards").
//
// The picture is a live shot of the screen, retaken in the background after every
// change (~/composables/library/useScreenPictures), so the card is the screen as it
// last looked rather than a wireframe of it. What it is — the name (renames in place),
// a count, the actions — sits on the frosted glass at the bottom.
//
// No picture yet (a screen not visited on any device since pictures existed, an empty
// one): generated art keyed on the name, with the screen glyph in a frosted disc — the
// phone cards' no-capture state. While a shot is being taken the card shimmers once.
//
// Clicking the picture either emits `open` (a live screen: go to it) or, with `zoom`,
// opens the picture enlarged (a saved screen).
//
// `shape` follows the device: landscape (16:10) on a desktop, portrait (9:16, the widget
// phone card's shape) on a phone, where the pictures are the phone's own stacked layout.
// The picture is always fitted whole over a blur of itself, so the other device's shot
// still reads in either shape. A workspace card hands its own picture layer (a mosaic of
// its screens) through the #picture slot.
//
// `outdated`: the screen changed since this picture was taken (it is retaken the next
// time the screen is visited) — a small amber dot says so.
import { textTileBackground } from '~/utils/community/postVisual'

const props = withDefaults(
  defineProps<{
    title: string
    /** The screen's picture (a data URL), when it has one. */
    picture?: string
    /** What the screen holds ("6 widgets · 2 wires"). */
    meta?: string
    /** The screen on the canvas right now. */
    current?: boolean
    /** The picture was just retaken: pulse once so the update is seen. */
    fresh?: boolean
    /** A shot is being taken right now. */
    shooting?: boolean
    /** Clicking the picture opens it enlarged instead of emitting `open`. */
    zoom?: boolean
    /** Label for the picture's click (what `open` does). */
    openLabel?: string
    /** The screen changed since its picture was taken. */
    outdated?: boolean
    /** 16:10 (desktop) or 9:16 (phone). */
    shape?: 'landscape' | 'portrait'
    editable?: boolean
    icon?: string
  }>(),
  { editable: true, icon: 'i-lucide-layout-dashboard', shape: 'landscape' }
)

const emit = defineEmits<{ rename: [value: string]; open: [] }>()

const { t } = useI18n({ useScope: 'global' })

const generatedArt = computed(() => textTileBackground(props.title || 'screen'))
const previewContent = { side: 'right' as const, align: 'center' as const, sideOffset: 10 }
</script>

<template>
  <div
    class="screen-card phone-card group relative w-full min-w-0 select-none overflow-hidden rounded-2xl bg-elevated"
    :class="[
      shape === 'portrait' ? 'aspect-[9/16]' : 'aspect-[16/10]',
      current ? 'screen-card--current' : '',
      fresh ? 'lib-thumb-fresh' : ''
    ]"
    :data-shape="shape"
    data-testid="library-screen-card"
  >
    <!-- The picture, or the art that stands in for it. Never interactive itself: the
         button layer over it is. -->
    <div class="pointer-events-none absolute inset-0" aria-hidden="true">
      <slot v-if="$slots.picture" name="picture" />
      <!-- Fitted, never cropped, over a blur of itself: the shot has the canvas's own
           shape (squarer with a panel docked beside it), and a screen cut off at the
           bottom is not that screen. -->
      <template v-else-if="picture">
        <img :src="picture" alt="" class="phone-backdrop absolute inset-0 size-full object-cover" draggable="false">
        <img
          :src="picture"
          alt=""
          class="absolute inset-0 size-full object-contain object-top"
          draggable="false"
          data-testid="library-screen-picture"
        >
      </template>
      <div
        v-else
        class="flex size-full items-center justify-center pb-8"
        :style="{ background: generatedArt }"
        data-testid="library-screen-art"
      >
        <span class="screen-card__light" />
        <span class="screen-card__mark">
          <UIcon :name="icon" class="size-6 text-white" />
        </span>
      </div>
      <span v-if="shooting" class="screen-card__shimmer nexow-skeleton" data-testid="library-screen-shooting" />
    </div>

    <UPopover v-if="zoom && picture" :content="previewContent" :ui="{ content: 'overflow-hidden p-0' }">
      <button
        type="button"
        class="absolute inset-0 z-[1] cursor-zoom-in"
        :aria-label="t('library.showPreview', { title })"
      />
      <template #content>
        <div class="w-96">
          <img :src="picture" :alt="title" class="block w-full" draggable="false">
          <p class="truncate border-t border-default px-2 py-1 text-[11px] text-muted">{{ title }}</p>
        </div>
      </template>
    </UPopover>
    <button
      v-else-if="openLabel"
      type="button"
      class="absolute inset-0 z-[1] cursor-pointer"
      :aria-label="openLabel"
      data-testid="library-screen-open"
      @click="emit('open')"
    />

    <span
      v-if="current"
      class="phone-badge phone-badge--primary pointer-events-none absolute left-1.5 top-1.5 z-[2]"
      data-testid="library-screen-current"
    >{{ t('library.screens.current') }}</span>
    <UTooltip v-if="outdated" :text="t('library.screens.outdated')">
      <span
        class="screen-card__outdated absolute right-2 top-2 z-[2]"
        role="img"
        :aria-label="t('library.screens.outdated')"
        data-testid="library-screen-outdated"
      />
    </UTooltip>

    <!-- The glass: name, what it holds, the actions. -->
    <div class="phone-glass absolute inset-x-1.5 bottom-1.5 z-[2] flex items-center gap-2 rounded-xl px-2 py-1.5 text-white">
      <div class="flex min-w-0 flex-1 flex-col">
        <UiEditableLabel
          :model-value="title"
          :editable="editable"
          class="min-w-0"
          label-class="block truncate text-xs font-semibold text-white drop-shadow-sm"
          input-class="w-full bg-transparent text-xs font-semibold text-white outline-none"
          @update:model-value="emit('rename', $event)"
        />
        <div class="screen-card__meta flex min-w-0 items-center gap-1.5">
          <span v-if="meta" class="min-w-0 truncate text-[10px] text-white/65" :title="meta">{{ meta }}</span>
          <slot name="meta" />
        </div>
      </div>
      <div v-if="$slots.actions" class="screen-card__actions flex shrink-0 items-center gap-0.5">
        <slot name="actions" />
      </div>
    </div>
  </div>
</template>

<style scoped>
/* The phone card's rim is a box-shadow, so the states live here. */
.screen-card {
  box-shadow: 0 0 0 1px var(--ui-border);
}

.screen-card--current,
.screen-card--current:hover {
  box-shadow:
    0 0 0 2px var(--ui-primary),
    0 10px 24px -12px color-mix(in oklch, var(--ui-primary) 45%, transparent);
}

.screen-card__light {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(70% 55% at 22% 12%, rgb(255 255 255 / 0.28), transparent 70%),
    radial-gradient(60% 50% at 88% 100%, rgb(0 0 0 / 0.22), transparent 70%);
}

.screen-card__mark {
  position: relative;
  display: flex;
  width: 3rem;
  height: 3rem;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  background: rgb(255 255 255 / 0.18);
  box-shadow:
    inset 0 0 0 1px rgb(255 255 255 / 0.35),
    0 12px 24px -10px rgb(0 0 0 / 0.45);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
}

/* Changed since its picture: a small amber dot with a dark rim, readable over any shot. */
.screen-card__outdated {
  width: 0.625rem;
  height: 0.625rem;
  border-radius: 9999px;
  background: var(--ui-warning);
  box-shadow:
    0 0 0 2px rgb(0 0 0 / 0.45),
    0 0 8px color-mix(in oklch, var(--ui-warning) 60%, transparent);
}

/* One sweep of light while a shot is being taken: only ever mounted for those few
   seconds, so it costs nothing at rest. */
.screen-card__shimmer {
  position: absolute;
  inset: 0;
  background: linear-gradient(100deg, transparent 30%, rgb(255 255 255 / 0.16) 50%, transparent 70%);
  background-size: 250% 100%;
  animation: screen-card-shimmer 1.6s ease-in-out infinite;
}

@keyframes screen-card-shimmer {
  from {
    background-position: 120% 0;
  }

  to {
    background-position: -120% 0;
  }
}

/* The tabs hand their usual meta and buttons (text-dimmed, neutral ghost); on the
   dark glass they read white. */
.screen-card__meta :deep(*) {
  color: rgb(255 255 255 / 0.65);
}

.screen-card__actions :deep(button) {
  color: rgb(255 255 255 / 0.9);
}

.screen-card__actions :deep(button:hover) {
  background: rgb(255 255 255 / 0.16);
}

@media (prefers-reduced-motion: reduce) {
  .screen-card__shimmer {
    animation: none;
  }
}
</style>
