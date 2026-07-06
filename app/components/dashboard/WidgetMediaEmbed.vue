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
      :sandbox="media.sandbox"
      :allowfullscreen="!media.allow.includes('fullscreen')"
      loading="lazy"
      :referrerpolicy="media.referrerPolicy || 'strict-origin-when-cross-origin'"
    />
    <a
      v-if="media.kind === 'iframe' && media.provider === 'web'"
      class="absolute right-2 top-2 z-10 rounded bg-black/70 px-2 py-1 text-[11px] font-medium text-white shadow-sm ring-1 ring-white/20 backdrop-blur transition hover:bg-black/85 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
      :href="media.url"
      target="_blank"
      rel="noopener noreferrer"
    >
      Open original
    </a>
    <video
      v-if="media.kind === 'video'"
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
