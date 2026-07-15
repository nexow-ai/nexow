<script setup lang="ts">
import { computed } from 'vue'
import { normalizeCopilotMarkdown } from '~/copilot/copilotTypes'

const props = defineProps<{
  text: string
  active?: boolean
}>()

const source = computed(() => normalizeCopilotMarkdown(props.text))
</script>

<template>
  <CodeMarkdownBody :source="source" :active="active" class="copilot-answer" />
</template>
