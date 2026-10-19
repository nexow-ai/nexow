<script setup lang="ts">
// The +/− lines of an edit_file call, from the snippet replaced and the snippet written.
import { computed } from 'vue'
import { lineDiff } from '~/codegen/lineDiff'

const props = defineProps<{
  oldText: string
  newText: string
  /** Where in the file the edit landed, when known. */
  line?: number
}>()

const diff = computed(() => lineDiff(props.oldText, props.newText))
/** Past this many lines the body collapses behind a "show all" (the stat still reads). */
const SHOW_MAX = 40
const expanded = defineModel<boolean>('expanded', { default: false })
const rows = computed(() => (expanded.value || diff.value.lines.length <= SHOW_MAX ? diff.value.lines : diff.value.lines.slice(0, SHOW_MAX)))
const hidden = computed(() => diff.value.lines.length - rows.value.length)
</script>

<template>
  <div class="wc-diff" :data-added="diff.added" :data-removed="diff.removed">
    <div
      v-for="(l, i) in rows"
      :key="i"
      class="wc-diff-line"
      :class="{ 'wc-diff-add': l.kind === 'add', 'wc-diff-del': l.kind === 'del' }"
    ><span class="wc-diff-sign" aria-hidden="true">{{ l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' ' }}</span><span class="wc-diff-text">{{ l.text }}</span></div>
    <button v-if="hidden > 0" type="button" class="wc-diff-more" @click="expanded = true">… +{{ hidden }}</button>
  </div>
</template>
