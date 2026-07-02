<script setup lang="ts">
import type { EmbeddedMedia } from '~/widgets/embedMedia'

defineProps<{ media: EmbeddedMedia }>()
</script>

<template>
  <div class="absolute inset-0 bg-black">
    <iframe
      v-if="media.kind === 'iframe'"
      :key="`${media.provider}:${media.url}`"
      class="h-full w-full border-0"
      :src="media.url"
      :title="media.title"
      :allow="media.allow"
      allowfullscreen
      loading="lazy"
      referrerpolicy="strict-origin-when-cross-origin"
    />
    <video
      v-else
      :key="`${media.provider}:${media.url}`"
      class="h-full w-full bg-black"
      :title="media.title"
      controls
      playsinline
      preload="metadata"
    >
      <source :src="media.url" :type="media.contentType">
    </video>
  </div>
</template>
