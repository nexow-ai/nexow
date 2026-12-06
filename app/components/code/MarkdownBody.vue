<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { marked } from 'marked'
import { sanitizeDocHtml } from '~/utils/security/sanitizeDocHtml'
import { safeMarked } from '~/utils/security/safeMarkdown'
import { renderMarkdownHtml } from '~/components/code/renderMarkdown.client'
import { guessCodeLanguage, isLikelyCode } from '~/components/code/codeLang'
import { guardMarkdownLinks } from '~/utils/dashboard/markdownLinks'
import type { DeepLinkQuery } from '~/deeplink/params'
import type { WidgetFile } from '~/widgets/files'

// Markdown (or raw code) with Shiki-highlighted fenced blocks. Falls back to
// CodeBlock when the whole string looks like a code blob. Shared anywhere prose
// may contain code: docs, copilot answers, widget/agent chat replies.
const props = defineProps<{
  source: string
  active?: boolean
  /** The widget tree this markdown belongs to (its docs): `assets/…` pictures, videos and
   *  links resolve against it, and ```mermaid blocks are drawn. Without it the markdown is
   *  rendered as plain text-and-code (chat replies, copilot answers, bundled docs). */
  files?: readonly WidgetFile[]
  /** App-authored markdown (the bundled connection docs) whose raw HTML must render.
   *  Everything else (LLM replies, user docs, board cards) leaves it off: raw HTML then
   *  shows as text and only http(s)/mailto/relative links survive (safeMarkdown). */
  trusted?: boolean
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
      const md = props.trusted ? marked : safeMarked
      html.value = sanitizeDocHtml(md.parse(src, { gfm: true, breaks: false }) as string)
      return
    }
    html.value = sanitizeDocHtml(await renderMarkdownHtml(src, props.trusted))
  },
  { immediate: true }
)

// ---- Docs: assets/ media + mermaid (client only, after the HTML is in the DOM) -------------
const bodyEl = ref<HTMLElement | null>(null)
const colorMode = useColorMode()
const { t } = useI18n({ useScope: 'global' })
let enhanceRun = 0
async function enhance(): Promise<void> {
  if (!import.meta.client || !props.files) return
  const run = ++enhanceRun
  await nextTick()
  const root = bodyEl.value
  if (!root || run !== enhanceRun) return
  const { enhanceDocMedia, renderMermaidBlocks } = await import('~/components/code/enhanceDocs.client')
  if (run !== enhanceRun) return
  await Promise.all([
    enhanceDocMedia(root, props.files),
    renderMermaidBlocks(root, { dark: colorMode.value === 'dark', errorLabel: t('widget.docs.diagramError') })
  ])
}
watch([html, () => props.files], () => { void enhance() }, { flush: 'post' })
onMounted(() => { void enhance() })
// A drawn diagram keeps the palette it was drawn in: redraw on a theme flip by re-rendering.
watch(() => colorMode.value, () => {
  if (!props.files || !html.value.includes('md-mermaid')) return
  const current = html.value
  html.value = ''
  void nextTick(() => { html.value = current })
})
</script>

<template>
  <CodeBlock v-if="likelyCode" :code="source" :language="codeLang" />
  <div v-else class="md-body text-sm leading-relaxed text-default">
    <div v-if="html" ref="bodyEl" v-html="html" />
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

/* Docs media (enhanceDocs): a picture or video never overflows the column. */
.md-body :deep(img),
.md-body :deep(.md-video) {
  max-width: 100%;
  height: auto;
  border-radius: 0.375rem;
  margin: 0.5rem 0;
}
.md-body :deep(.md-video) { display: block; background: var(--ui-bg-elevated); }
.md-body :deep(.md-asset-missing) { opacity: 0.55; }
.md-body :deep(.md-mermaid) {
  margin: 0.6rem 0;
  overflow-x: auto;
}
.md-body :deep(.md-mermaid svg) { max-width: 100%; height: auto; display: block; margin: 0 auto; }
.md-body :deep(.md-mermaid--error)::after {
  content: attr(data-error);
  display: block;
  font-size: 0.75em;
  color: var(--ui-error);
}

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
