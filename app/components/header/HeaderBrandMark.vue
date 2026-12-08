<script setup lang="ts">
// The header's brand graphic: the wordmark (`full`) or the square mark — and on Elite,
// the user's own logo in either slot (gated in effectivePrefs).
defineProps<{ full: boolean }>()
defineEmits<{ load: [] }>()
const { effectivePrefs } = useAppearance()
const brandLogo = computed(() => effectivePrefs.value.brandLogo)
</script>

<template>
  <img v-if="full && brandLogo" :src="brandLogo" alt="" class="h-5 w-auto max-w-32 object-contain" @load="$emit('load')">
  <UColorModeImage
    v-else-if="full"
    light="/logo-black.png"
    dark="/logo-white.png"
    alt="Nexow"
    class="h-5 w-auto"
    @load="$emit('load')"
  />
  <UiNexowMarkIcon v-else size="md" />
</template>
