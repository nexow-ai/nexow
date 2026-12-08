<script setup lang="ts">
const props = withDefaults(defineProps<{
  size?: 'sm' | 'md' | 'lg'
  /** Escape hatch for hosts on their own size scale (the dock's puck): a size-*
   *  class that replaces the preset. Fallthrough `class` can't do this — it lands
   *  on the wrapper, not the masked spans. */
  sizeClass?: string
}>(), {
  size: 'sm',
  sizeClass: undefined
})

// An Elite brand logo replaces the mark everywhere it's drawn (gated in effectivePrefs).
const { effectivePrefs } = useAppearance()
const brandLogo = computed(() => effectivePrefs.value.brandLogo)

const sizeClass = computed(() => {
  if (props.sizeClass) return props.sizeClass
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
  <span class="inline-flex shrink-0 items-center justify-center leading-none">
    <img v-if="brandLogo" :src="brandLogo" alt="" aria-hidden="true" class="object-contain" :class="sizeClass">
    <template v-else>
      <span
        class="inline-block bg-black dark:hidden"
        :class="sizeClass"
        :style="maskLight"
        aria-hidden="true"
      />
      <!-- No text node between the pair: in an inline-flex it becomes a gap and
           shoves the dark-mode mark (the second span) to the right. -->
      <span
        class="hidden bg-white dark:inline-block"
        :class="sizeClass"
        :style="maskDark"
        aria-hidden="true"
      />
    </template>
  </span>
</template>
