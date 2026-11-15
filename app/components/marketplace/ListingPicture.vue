<script setup lang="ts">
// MarketplaceListingPicture — the picture a screen or workspace listing carries (its
// publisher's shot of it, migration 0213), wherever the listing is shown: its post, its
// page. Fitted whole over a blur of itself, never cropped: a screen shot has its canvas's
// own shape (squarer with a panel docked, portrait from a phone), and a screen cut off is
// not that screen. The 16:10 frame matches the wireframe it replaces.
defineProps<{ src: string; alt?: string }>()
</script>

<template>
  <div class="relative aspect-[16/10] w-full overflow-hidden rounded-md border border-default bg-elevated" data-testid="listing-picture">
    <img :src="src" alt="" aria-hidden="true" class="phone-backdrop absolute inset-0 size-full object-cover" draggable="false">
    <img :src="src" :alt="alt ?? ''" class="absolute inset-0 size-full object-contain" draggable="false">
  </div>
</template>
