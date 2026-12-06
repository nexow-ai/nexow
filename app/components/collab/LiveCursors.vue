<script setup lang="ts">
// Other people's pointers, drawn over whatever is underneath.
//
// One component for both live surfaces — a public profile page and a
// collaborative screen — because they draw the identical thing and the moment
// there are two of these they drift: one gets the reduced-motion rule, the other
// gets the avatar fix, and the same person ends up looking different depending on
// where you meet them.
//
// It is a PAINT LAYER and nothing else: no emits, no state, no listeners. That is
// load-bearing rather than stylistic — the layer sits over widget iframes and
// profile content, so `pointer-events-none` is the difference between a cursor
// overlay and a screen that has stopped accepting clicks. `aria-hidden` for the
// same reason in the other direction: a screen reader announcing every mouse
// movement of everyone in the room would be unusable.
//
// Positions are fractions of the layer's own box, so the caller decides what the
// coordinates mean by sizing that box. The canvas hands it a `size.w × size.h`
// element (fractions there are relative to the viewport, not the scrollable
// content); the profile page hands it `inset-0`.

import type { LiveCursor } from '~/utils/liveCursor'

withDefaults(
  defineProps<{
    cursors: LiveCursor[]
    /** Show the name chip. Off for decorative use where the arrows alone read
     *  as "other people are here" and a wall of names would be noise. */
    labels?: boolean
    /** The layer's own box. Defaults to filling the nearest positioned parent. */
    layerClass?: string
  }>(),
  { labels: true, layerClass: 'absolute inset-0 overflow-hidden' }
)
</script>

<template>
  <div class="pointer-events-none z-30" :class="layerClass" aria-hidden="true">
    <div
      v-for="cursor in cursors"
      :key="cursor.id"
      class="remote-cursor absolute"
      :style="{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%`, '--cursor-color': cursor.color }"
    >
      <svg viewBox="0 0 24 24" class="cursor-pointer size-5" aria-hidden="true">
        <path
          fill="currentColor"
          d="M4 2l14 8.5-6.2 1.4 2.8 7.3-2.4 1-2.8-7.3L4 18z"
        />
      </svg>
      <div v-if="labels" class="cursor-chip">
        <UAvatar :src="cursor.avatar ?? undefined" :alt="cursor.name" size="3xs" class="rounded-full" />
        <span class="max-w-24 truncate">{{ cursor.name }}</span>
        <UIcon
          v-if="cursor.glyph"
          :name="cursor.glyph === 'eye' ? 'i-lucide-eye' : 'i-lucide-sparkles'"
          class="size-2.5 shrink-0 opacity-80"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.remote-cursor {
  transform: translate(-2px, -2px);
  /* Short enough to feel like the person's own hand, long enough to smooth the
     40ms broadcast cadence into a glide rather than a stutter. */
  transition: left 80ms linear, top 80ms linear;
  color: var(--cursor-color);
}

.cursor-pointer {
  filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.35));
}

.cursor-chip {
  position: absolute;
  left: 0.85rem;
  top: 0.85rem;
  display: inline-flex;
  max-width: 8rem;
  align-items: center;
  gap: 0.25rem;
  border-radius: 9999px;
  border: 1px solid color-mix(in srgb, var(--cursor-color) 35%, transparent);
  background: color-mix(in srgb, var(--cursor-color) 18%, var(--ui-bg));
  padding: 0.125rem 0.375rem 0.125rem 0.125rem;
  font-size: 0.625rem;
  font-weight: 500;
  color: var(--ui-text-highlighted);
  white-space: nowrap;
}

/* Several pointers gliding continuously is exactly the motion this setting is
   about. Jump instead — the information (who is where) survives, the movement
   doesn't. */
@media (prefers-reduced-motion: reduce) {
  .remote-cursor {
    transition: none;
  }
}
</style>
