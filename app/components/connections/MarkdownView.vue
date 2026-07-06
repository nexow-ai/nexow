<script setup lang="ts">
// Renders trusted, app-authored connection docs (markdown) to HTML. The source is
// our own bundled markdown (connectionDocs' import.meta.glob), so this v-html is safe
// by construction — no untrusted input reaches it (see docs/SECURITY.md). The output
// is still run through sanitizeDocHtml() as defense-in-depth so that a future change
// which ever routes untrusted markdown here can't inject script/handlers.
import { computed } from 'vue'
import { marked } from 'marked'
import { sanitizeDocHtml } from '~/utils/security/sanitizeDocHtml'

const props = defineProps<{ source: string }>()

const html = computed(() =>
  sanitizeDocHtml(marked.parse(props.source ?? '', { gfm: true, breaks: false }) as string)
)
</script>

<template>
  <div class="md-body text-sm text-default" v-html="html" />
</template>

<style scoped>
.md-body :deep(h1),
.md-body :deep(h2),
.md-body :deep(h3) {
  font-weight: 600;
  color: var(--ui-text-highlighted);
  line-height: 1.3;
  margin: 1rem 0 0.5rem;
}
.md-body :deep(h1) { font-size: 1rem; }
.md-body :deep(h2) { font-size: 0.9rem; }
.md-body :deep(h3) { font-size: 0.825rem; }
.md-body :deep(p) { margin: 0.5rem 0; line-height: 1.55; }
.md-body :deep(ul),
.md-body :deep(ol) { margin: 0.5rem 0; padding-left: 1.1rem; }
.md-body :deep(li) { margin: 0.2rem 0; list-style: disc; }
.md-body :deep(ol li) { list-style: decimal; }
.md-body :deep(a) { color: var(--ui-primary); text-decoration: underline; }
.md-body :deep(code) {
  font-family: var(--font-mono, monospace);
  font-size: 0.78em;
  background: var(--ui-bg-elevated);
  padding: 0.1em 0.35em;
  border-radius: 0.25rem;
}
.md-body :deep(pre) {
  background: var(--ui-bg-elevated);
  padding: 0.7rem;
  border-radius: 0.4rem;
  overflow-x: auto;
  margin: 0.6rem 0;
}
.md-body :deep(pre code) { background: transparent; padding: 0; }
.md-body :deep(table) {
  width: 100%;
  border-collapse: collapse;
  margin: 0.6rem 0;
  font-size: 0.8em;
}
.md-body :deep(th),
.md-body :deep(td) {
  border: 1px solid var(--ui-border);
  padding: 0.3rem 0.5rem;
  text-align: left;
}
.md-body :deep(th) { background: var(--ui-bg-elevated); font-weight: 600; }
.md-body :deep(blockquote) {
  border-left: 3px solid var(--ui-border);
  padding-left: 0.7rem;
  margin: 0.6rem 0;
  color: var(--ui-text-muted);
}
.md-body :deep(hr) { border: 0; border-top: 1px solid var(--ui-border); margin: 0.9rem 0; }
</style>
