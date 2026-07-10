<script setup lang="ts">
import { computed } from 'vue'
import { marked } from 'marked'
import { normalizeCopilotMarkdown } from '~/copilot/copilotTypes'
import { sanitizeDocHtml } from '~/utils/security/sanitizeDocHtml'

const props = defineProps<{
  text: string
  active?: boolean
}>()

const html = computed(() => {
  const src = normalizeCopilotMarkdown(props.text)
  if (!src) return ''
  return sanitizeDocHtml(marked.parse(src, { gfm: true, breaks: false }) as string)
})
</script>

<template>
  <div class="copilot-answer md-body text-sm leading-relaxed text-default">
    <div v-if="html" v-html="html" />
    <span v-if="active" class="copilot-caret" aria-hidden="true">▋</span>
  </div>
</template>

<style scoped>
.md-body :deep(h1),
.md-body :deep(h2),
.md-body :deep(h3),
.md-body :deep(h4) {
  font-weight: 600;
  color: var(--ui-text-highlighted);
  line-height: 1.35;
  margin: 0.85rem 0 0.35rem;
}
.md-body :deep(h2) { font-size: 0.92rem; }
.md-body :deep(h3) { font-size: 0.86rem; }
.md-body :deep(p) { margin: 0.45rem 0; }
.md-body :deep(p:first-child) { margin-top: 0; }
.md-body :deep(ul),
.md-body :deep(ol) {
  margin: 0.4rem 0 0.5rem;
  padding-left: 1.15rem;
}
.md-body :deep(li) { margin: 0.25rem 0; }
.md-body :deep(ul li) { list-style: disc; }
.md-body :deep(ol li) { list-style: decimal; }
.md-body :deep(a) {
  color: var(--ui-text-highlighted);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.md-body :deep(code) {
  font-family: var(--font-mono, monospace);
  font-size: 0.82em;
  background: var(--ui-bg-elevated);
  padding: 0.08em 0.3em;
  border-radius: 0.25rem;
}
.md-body :deep(strong) { color: var(--ui-text-highlighted); font-weight: 600; }

.copilot-caret {
  display: inline-block;
  margin-inline-start: 1px;
  color: var(--ui-text-highlighted);
  animation: copilot-blink 1s step-end infinite;
}
@keyframes copilot-blink {
  50% { opacity: 0; }
}
</style>
