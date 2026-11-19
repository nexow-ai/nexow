<script setup lang="ts">
// "2 new comments" — floats at the bottom of an open thread when comments land
// while the reader is further up (the comments' counterpart of NewPostsPill).
// Tapping it goes to the first one they have not seen.
//
// The wrapper is a zero-height sticky row at the END of the thread, so it floats
// over the bottom edge of whatever scrolls the thread — the thread itself in the
// modal's rail, the panel or the page when the thread is inline — and takes no
// room when there is nothing to say.
defineProps<{ count: number }>()

const emit = defineEmits<{ jump: [] }>()

const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div class="pointer-events-none sticky bottom-2 z-20 flex h-0 items-end justify-center">
    <Transition name="new-comments-pill">
      <button
        v-if="count > 0"
        type="button"
        class="pointer-events-auto flex items-center gap-1.5 rounded-full bg-primary px-3 py-1 text-xs font-semibold text-inverted shadow-lg shadow-primary/30 ring-1 ring-white/20 transition-transform hover:scale-[1.03] active:scale-95"
        data-testid="new-comments-pill"
        @click="emit('jump')"
      >
        <UIcon name="i-lucide-arrow-down" class="size-3.5" />
        <span aria-live="polite">{{ t('community.comments.newComments', { n: count }, count) }}</span>
      </button>
    </Transition>
  </div>
</template>

<style scoped>
.new-comments-pill-enter-active {
  transition: opacity 220ms ease, transform 320ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.new-comments-pill-leave-active {
  transition: opacity 160ms ease, transform 160ms ease;
}

.new-comments-pill-enter-from,
.new-comments-pill-leave-to {
  opacity: 0;
  transform: translateY(12px) scale(0.9);
}

@media (prefers-reduced-motion: reduce) {
  .new-comments-pill-enter-active,
  .new-comments-pill-leave-active {
    transition: opacity 120ms linear;
  }

  .new-comments-pill-enter-from,
  .new-comments-pill-leave-to {
    transform: none;
  }
}
</style>
