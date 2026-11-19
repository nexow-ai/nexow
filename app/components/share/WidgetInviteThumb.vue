<script setup lang="ts">
// The picture an invitation shows for its widget: the icon snapshotted with the
// share (0159 `widget_direct_shares.icon` — a square its owner chose), or the
// default widget glyph. A share carries no captured preview: the sender's
// `thumbnail` doc is owner-only, so the icon is all there is to show.
defineProps<{
  url: string | null
  /** Painted over a coloured bubble (the viewer's own message). */
  onColor?: boolean
}>()

const failed = ref(false)
</script>

<template>
  <span
    class="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-xl"
    :class="onColor ? 'bg-white/20' : 'bg-primary/10'"
    data-testid="widget-invite-thumb"
  >
    <img
      v-if="url && !failed"
      :src="url"
      alt=""
      class="size-full object-cover"
      loading="lazy"
      decoding="async"
      @error="failed = true"
    >
    <UIcon v-else name="i-lucide-box" class="size-5" :class="onColor ? '' : 'text-primary'" />
  </span>
</template>
