<script setup lang="ts">
// The one loading placeholder for panel content: a few pulsing rows, in place of
// the old centred spinner. Wrappers keep their own v-if / padding; this just fills them.
withDefaults(defineProps<{ rows?: number }>(), { rows: 3 })
const WIDTHS = ['w-full', 'w-[82%]', 'w-[64%]', 'w-[74%]']
</script>

<template>
  <div class="flex w-full flex-col gap-2.5 px-3" role="status" aria-busy="true">
    <USkeleton
      v-for="n in rows"
      :key="n"
      class="h-3.5 rounded-full"
      :class="WIDTHS[(n - 1) % WIDTHS.length]"
    />
  </div>
</template>
