<script setup lang="ts">
// Renderless: hands the panel inside it (placeholder or the real one) its
// settled / activated flags — see usePanelLife. It renders only its slot, so the
// panel's <aside> stays a direct child of the stack, which main.css styles off.
import { providePanelLife } from '~/composables/ui-chrome/usePanelLife'

const props = defineProps<{
  settled: boolean
  activated: boolean
}>()

providePanelLife({
  settled: toRef(props, 'settled'),
  activated: toRef(props, 'activated')
})
</script>

<template>
  <slot />
</template>
