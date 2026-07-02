<script setup lang="ts">
// Mounts one hidden LinkRuntime per enabled Link that has generated code. Placed
// once inside the canvas so the Link iframes live as long as the dashboard does.
// Also loads the Link store on mount so the routing hub (which reads the same
// useState) has data to route with.
import { computed, onMounted } from 'vue'
import { useLinks } from '~/composables/links/useLinks'
import { activeLinkCode } from '~/widgets/db/linkDb'

const { links, load } = useLinks()

onMounted(load)

const runnable = computed(() =>
  links.value
    .filter((l) => l.enabled)
    .map((l) => ({ id: l.id, code: activeLinkCode(l) }))
    .filter((l) => l.code)
)
</script>

<template>
  <div class="hidden">
    <LinksRuntime v-for="l in runnable" :key="l.id" :link-id="l.id" :code="l.code" />
  </div>
</template>
