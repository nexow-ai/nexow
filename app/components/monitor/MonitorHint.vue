<script setup lang="ts">
// One-sentence metric explanation. Matches the Stats tab's title-hint, but as a
// focusable info icon so it works on touch (no hover) and for keyboard users.
defineProps<{ text: string }>()
</script>

<template>
  <UTooltip :text="text">
    <button
      type="button"
      class="inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm text-dimmed hover:text-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
      :aria-label="text"
    >
      <UIcon name="i-lucide-info" class="size-3" />
    </button>
  </UTooltip>
</template>
