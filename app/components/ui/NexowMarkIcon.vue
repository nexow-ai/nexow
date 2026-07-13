<script setup lang="ts">
const props = withDefaults(defineProps<{
  size?: 'sm' | 'md' | 'lg'
}>(), {
  size: 'sm'
})

const sizeClass = computed(() => {
  switch (props.size) {
    case 'lg': return 'size-10'
    // The header's brand. Sized to clear the bar's accent rule rather than fill the
    // bar edge to edge — the rule runs under the brand whenever the first workspace
    // is the active one.
    case 'md': return 'size-5'
    default: return 'size-4'
  }
})

const maskLight: Record<string, string> = {
  WebkitMaskImage: 'url(/favicon-black.png)',
  maskImage: 'url(/favicon-black.png)',
  WebkitMaskRepeat: 'no-repeat',
  maskRepeat: 'no-repeat',
  WebkitMaskPosition: 'center',
  maskPosition: 'center',
  WebkitMaskSize: 'contain',
  maskSize: 'contain'
}

const maskDark: Record<string, string> = {
  WebkitMaskImage: 'url(/favicon.png)',
  maskImage: 'url(/favicon.png)',
  WebkitMaskRepeat: 'no-repeat',
  maskRepeat: 'no-repeat',
  WebkitMaskPosition: 'center',
  maskPosition: 'center',
  WebkitMaskSize: 'contain',
  maskSize: 'contain'
}
</script>

<template>
  <span class="inline-flex shrink-0 items-center">
    <span
      class="inline-block bg-black dark:hidden"
      :class="sizeClass"
      :style="maskLight"
      aria-hidden="true"
    />
    <span
      class="hidden bg-white dark:inline-block"
      :class="sizeClass"
      :style="maskDark"
      aria-hidden="true"
    />
  </span>
</template>
