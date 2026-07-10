<script setup lang="ts">
import { ref, watch } from 'vue'
import { highlightCode } from '~/components/code/highlight.client'

// Read-only, syntax-highlighted code view. Just the beautified source — no
// chrome. Shiki produces themed `<span>`s; the `.shiki` class drives the
// light/dark colour swap (see main.css). highlight.client.ts keeps Shiki out of
// the Cloudflare Worker bundle (see highlight.client.ts).
const props = withDefaults(
  defineProps<{ code: string; language?: string }>(),
  { language: 'js' }
)

const inner = ref('')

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
      inner.value = escapeHtml(props.code ?? '')
      return
    }
    inner.value = await highlightCode(props.code ?? '', props.language)
  },
  { immediate: true }
)
</script>

<template>
  <pre
    class="shiki m-0 rounded-lg border border-default bg-default/40 p-2 font-mono text-[11px] leading-relaxed [&_.line]:block"
  ><code v-html="inner" /></pre>
</template>
