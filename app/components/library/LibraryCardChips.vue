<script setup lang="ts">
// The top-left chips of a Library card: the star (always shown once set, so favorites
// read at a glance) and the history, which holds every version of the card plus the
// count of older automatic copies folded under it.
defineProps<{
  favorite: boolean
  hasHistory: boolean
  /** Older automatic copies folded under the card (see libraryCards). */
  olderCopies: number
}>()

const emit = defineEmits<{ toggleFavorite: []; openHistory: [] }>()
</script>

<template>
  <div class="flex items-center gap-1">
    <button
      type="button"
      class="card-chip"
      :class="favorite ? 'card-chip--on' : 'card-chip--reveal'"
      :aria-pressed="favorite"
      :aria-label="favorite ? $t('library.org.unfavorite') : $t('library.org.favorite')"
      data-testid="card-favorite"
      @click.stop="emit('toggleFavorite')"
    >
      <!-- Inline so a set star can be FILLED (the icon set ships outlines only). -->
      <svg viewBox="0 0 24 24" class="size-3.5" aria-hidden="true">
        <path
          :fill="favorite ? 'currentColor' : 'none'"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="2"
          d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z"
        />
      </svg>
    </button>
    <button
      v-if="hasHistory"
      type="button"
      class="card-chip"
      :aria-label="$t('library.org.history')"
      data-testid="card-history"
      @click.stop="emit('openHistory')"
    >
      <UIcon name="i-lucide-history" class="size-3.5" />
      <span v-if="olderCopies" class="card-chip__count">+{{ olderCopies }}</span>
    </button>
  </div>
</template>

<style scoped>
/* A wash so the chips survive sitting on a captured banner, and still read as quiet
   controls on the card. */
.card-chip {
  display: inline-flex;
  height: 1.25rem;
  min-width: 1.25rem;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  gap: 0.15rem;
  border-radius: 9999px;
  padding: 0 0.25rem;
  background: color-mix(in oklch, var(--ui-bg) 72%, transparent);
  color: var(--ui-text-muted);
  cursor: pointer;
  transition: color 0.12s, background 0.12s, opacity 0.12s;
}

.card-chip:hover {
  background: var(--ui-bg-accented);
  color: var(--ui-text-highlighted);
}

/* A set star is always visible; an unset one shows on hover of the card (the card is
   LibraryRow's `.group`), and always on touch, where there is no hover. */
.card-chip--on {
  color: rgb(251 191 36);
}
.card-chip--reveal {
  opacity: 0;
}
.group:hover .card-chip--reveal,
.card-chip--reveal:focus-visible {
  opacity: 1;
}
@media (pointer: coarse) {
  .card-chip--reveal {
    opacity: 1;
  }
}

.card-chip__count {
  font-size: 9.5px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
</style>
