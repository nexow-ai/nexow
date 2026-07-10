<script setup lang="ts">
import type { ProfileFloatingEvent } from '~/composables/account/useProfileLiveRoom'
import { profileStickerById } from '~/utils/profile/stickers'

defineProps<{
  events: ProfileFloatingEvent[]
}>()
</script>

<template>
  <div class="pointer-events-none absolute inset-0 z-20 overflow-hidden" aria-hidden="true">
    <TransitionGroup name="float-item" tag="div" class="absolute inset-0">
      <div
        v-for="event in events"
        :key="event.id"
        class="float-item absolute"
        :style="{ left: `${event.x * 100}%`, top: `${event.y * 100}%` }"
      >
        <span v-if="event.kind === 'reaction'" class="float-emoji">{{ event.emoji }}</span>
        <img
          v-else
          :src="profileStickerById(event.stickerId)?.src"
          :alt="profileStickerById(event.stickerId)?.label ?? event.stickerId"
          class="float-sticker"
        >
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.float-item {
  transform: translate(-50%, -50%);
}

.float-emoji {
  display: block;
  font-size: 1.75rem;
  line-height: 1;
  filter: drop-shadow(0 2px 6px rgb(0 0 0 / 0.25));
  animation: float-up 2.4s ease-out forwards;
}

.float-sticker {
  width: 3rem;
  height: 3rem;
  object-fit: contain;
  filter: drop-shadow(0 2px 8px rgb(0 0 0 / 0.25));
  animation: float-up 2.4s ease-out forwards;
}

.float-item-enter-active {
  transition: opacity 120ms ease;
}

.float-item-leave-active {
  transition: opacity 240ms ease;
}

.float-item-enter-from,
.float-item-leave-to {
  opacity: 0;
}

@keyframes float-up {
  0% {
    opacity: 0;
    transform: translateY(0) scale(0.6);
  }
  12% {
    opacity: 1;
    transform: translateY(-0.25rem) scale(1);
  }
  100% {
    opacity: 0;
    transform: translateY(-5rem) scale(1.15);
  }
}
</style>
