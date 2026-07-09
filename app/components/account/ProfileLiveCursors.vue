<script setup lang="ts">
import type { ProfileRemoteCursor } from '~/composables/account/useProfileLiveRoom'

defineProps<{
  cursors: ProfileRemoteCursor[]
}>()
</script>

<template>
  <div class="pointer-events-none absolute inset-0 z-30 overflow-hidden" aria-hidden="true">
    <div
      v-for="cursor in cursors"
      :key="cursor.userId"
      class="remote-cursor absolute"
      :style="{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%`, '--cursor-color': cursor.color }"
    >
      <svg viewBox="0 0 24 24" class="cursor-pointer size-5" aria-hidden="true">
        <path
          fill="currentColor"
          d="M4 2l14 8.5-6.2 1.4 2.8 7.3-2.4 1-2.8-7.3L4 18z"
        />
      </svg>
      <div class="cursor-chip">
        <UAvatar :src="cursor.avatar ?? undefined" :alt="cursor.name" size="3xs" class="rounded-full" />
        <span class="max-w-24 truncate">{{ cursor.name }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.remote-cursor {
  transform: translate(-2px, -2px);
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
</style>
