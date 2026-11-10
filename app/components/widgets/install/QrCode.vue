<script setup lang="ts">
// A link as a scannable code. Generated here on the device, because the link holds a one-time
// sign-in ticket and a third-party QR service would see it. The SVG comes from uqr and contains
// only rectangles, never the text it encodes, so rendering it as HTML is safe.
import { renderSVG } from 'uqr'

const props = defineProps<{ value: string; label: string }>()
const svg = computed(() => renderSVG(props.value, { ecc: 'M', border: 2, blackColor: '#000000', whiteColor: '#ffffff' }))
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div class="install-qr size-48 overflow-hidden rounded-xl bg-white p-1" role="img" :aria-label="label" v-html="svg" />
</template>

<style scoped>
.install-qr :deep(svg) { display: block; width: 100%; height: 100%; }
</style>
