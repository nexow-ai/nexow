<script setup lang="ts">
// What a tab prints in its icon box: the typed letter or emoji as it stands, or —
// when the icon is a `logo:` token — the connection's logo.
//
// Every strip that draws one mounts this rather than interpolating the string,
// because a token IS a string: the one site that forgot would print
// "logo:binance/binance-icon.svg" across its tab. The box belongs to the caller
// (they run 20px, 24px, and a measured mirror of each) and is not always square,
// so the logo takes the box's WIDTH and squares itself off that — the rail's box
// is a tall sliver, and a mark stretched down it would read as a bar.
//
// The mark fills a circle — no plate. Catalogue tiles still plate contain-fit
// marks on white; a tab is too small for that frame and it reads as a halo.
import { resolveConnectionIcon } from '~/connections/logoAssets'

const props = defineProps<{ value: string }>()

const logo = computed(() => resolveConnectionIcon(props.value))
</script>

<template>
  <span class="flex size-full items-center justify-center">
    <span
      v-if="logo"
      class="flex aspect-square w-full max-h-full items-center justify-center overflow-hidden rounded-full"
    >
      <img :src="logo" alt="" class="size-full object-cover" draggable="false">
    </span>
    <template v-else>{{ value }}</template>
  </span>
</template>
