<script setup lang="ts">
import { ref, watch } from 'vue'
import { highlightCodeHtml } from '~/components/code/highlight.client'

// Read-only Shiki syntax highlighting — same engine + theme classes as Nuxt UI
// ProsePre (material-theme-lighter / material-theme-palenight).
const props = withDefaults(
  defineProps<{ code: string; language?: string; bare?: boolean }>(),
  { language: 'js', bare: false }
)

const html = ref('')

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

watch(
  () => [props.code, props.language],
  async () => {
    if (import.meta.server) {
      html.value = `<pre class="shiki"><code>${escapeHtml(props.code ?? '')}</code></pre>`
      return
    }
    html.value = await highlightCodeHtml(props.code ?? '', props.language)
  },
  { immediate: true }
)
</script>

<template>
  <div
    class="code-block m-0 font-mono text-[11px] leading-relaxed [&_.line]:block"
    :class="
      bare
        ? '[&_pre]:m-0 [&_pre]:rounded-none [&_pre]:border-0 [&_pre]:bg-transparent [&_pre]:p-0'
        : '[&_pre]:m-0 [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-default [&_pre]:bg-default/40 [&_pre]:p-2'
    "
    v-html="html"
  />
</template>
