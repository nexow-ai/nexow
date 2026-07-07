<script setup lang="ts">
const props = withDefaults(defineProps<{
  size?: 'sm' | 'md' | 'lg'
}>(), {
  size: 'sm'
})

const sizeClass = computed(() => {
  switch (props.size) {
    case 'lg': return 'size-10'
    case 'md': return 'size-7'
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
      class="inline-block bg-gradient-to-br from-[#5b8cff] to-[#22d3ee] dark:hidden"
      :class="sizeClass"
      :style="maskLight"
      aria-hidden="true"
    />
    <span
      class="hidden bg-gradient-to-br from-[#5b8cff] to-[#22d3ee] dark:inline-block"
      :class="sizeClass"
      :style="maskDark"
      aria-hidden="true"
    />
  </span>
</template>
