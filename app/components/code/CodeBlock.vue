<script setup lang="ts">
import { ref, watch } from 'vue'
import { highlightCode } from '~/components/code/highlight'

// Read-only, syntax-highlighted code view. Just the beautified source — no
// chrome. Shiki produces themed `<span>`s; the `.shiki` class drives the
// light/dark colour swap (see main.css).
const props = withDefaults(
  defineProps<{ code: string; language?: string }>(),
  { language: 'js' }
)

const inner = ref('')

watch(
  () => [props.code, props.language],
  async () => {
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
