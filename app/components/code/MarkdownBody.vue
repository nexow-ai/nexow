<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { marked } from 'marked'
import { sanitizeDocHtml } from '~/utils/security/sanitizeDocHtml'
import { renderMarkdownHtml } from '~/components/code/renderMarkdown.client'
import { guessCodeLanguage, isLikelyCode } from '~/components/code/codeLang'
import { guardMarkdownLinks } from '~/utils/dashboard/markdownLinks'
import type { DeepLinkQuery } from '~/deeplink/params'

// Markdown (or raw code) with Shiki-highlighted fenced blocks. Falls back to
// CodeBlock when the whole string looks like a code blob. Shared anywhere prose
// may contain code: docs, copilot answers, widget/agent chat replies.
const props = defineProps<{
  source: string
  active?: boolean
}>()

const nuxtApp = useNuxtApp()
const route = useRoute()

// A link in this markdown must not replace the dashboard (see ~/utils/dashboard/markdownLinks).
// Bound once for the page on first mount; the deep-link engine is loaded only when a
// dashboard link is actually clicked, so a server-rendered docs page never imports it.
onMounted(() => {
  guardMarkdownLinks({
    origin: window.location.origin,
    currentPath: () => route.path,
    applyQuery: (query) => {
      void import('~/composables/ui-chrome/useDeepLinks').then(({ useDeepLinks }) => {
        nuxtApp.runWithContext(() => useDeepLinks().applyQuery(query as DeepLinkQuery))
      })
    },
    openTab: (url) => { window.open(url, '_blank', 'noopener,noreferrer') }
  })
})

const html = ref('')
const likelyCode = computed(() => isLikelyCode(props.source))
const codeLang = computed(() => guessCodeLanguage(props.source))

watch(
  () => props.source,
  async (src) => {
    if (!src?.trim() || likelyCode.value) {
      html.value = ''
      return
    }
    if (import.meta.server) {
      html.value = sanitizeDocHtml(marked.parse(src, { gfm: true, breaks: false }) as string)
      return
    }
    html.value = sanitizeDocHtml(await renderMarkdownHtml(src))
  },
  { immediate: true }
)
</script>

<template>
  <CodeBlock v-if="likelyCode" :code="source" :language="codeLang" />
  <div v-else class="md-body text-sm leading-relaxed text-default">
    <div v-if="html" v-html="html" />
    <span v-if="active" class="md-caret" aria-hidden="true">▋</span>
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

.md-caret {
  display: inline-block;
  margin-inline-start: 1px;
  color: var(--ui-text-highlighted);
  animation: md-caret-blink 1s step-end infinite;
}
@keyframes md-caret-blink {
  50% { opacity: 0; }
}
</style>
