<script setup lang="ts">
// A labelled settings group for the Appearance tab. Mirrors the Shortcuts tab's
// group styling (muted xs header) and exposes a reset affordance that only shows
// when the section differs from its default.
defineProps<{ title: string, customized?: boolean }>()
defineEmits<{ reset: [] }>()
</script>

<template>
  <section class="mb-3">
    <div class="flex items-center justify-between gap-2 px-1 pb-1.5 pt-1">
      <span class="text-xs font-medium text-muted">{{ title }}</span>
      <UButton
        v-if="customized"
        icon="i-lucide-rotate-ccw"
        size="3xs"
        color="neutral"
        variant="ghost"
        square
        :aria-label="$t('settings.appearance.resetToDefault')"
        @click="$emit('reset')"
      />
    </div>
    <slot />
  </section>
</template>
