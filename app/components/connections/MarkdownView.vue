<script setup lang="ts">
// Renders trusted, app-authored connection docs (markdown) to HTML. The source is
// our own bundled markdown (connectionDocs' import.meta.glob), so this v-html is safe
// by construction — no untrusted input reaches it (see docs/SECURITY.md). The output
// is still run through sanitizeDocHtml() as defense-in-depth so that a future change
// which ever routes untrusted markdown here can't inject script/handlers.
const props = defineProps<{ source: string }>()
</script>

<template>
  <CodeMarkdownBody :source="source" class="connections-md" />
</template>

<style scoped>
.connections-md :deep(a) { color: var(--ui-primary); }
</style>
