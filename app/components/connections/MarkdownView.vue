<script setup lang="ts">
// Renders trusted, app-authored connection docs (markdown) to HTML. The source is
// our own bundled markdown (connectionDocs' import.meta.glob), so it is the one caller
// that passes `trusted`: its raw HTML tables must render. Never pass anything else here.
// The output still goes through sanitizeDocHtml() as defense-in-depth.
const props = defineProps<{ source: string }>()
</script>

<template>
  <CodeMarkdownBody :source="source" trusted class="connections-md" />
</template>

<style scoped>
.connections-md :deep(a) { color: var(--ui-primary); }
</style>
