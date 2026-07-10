<script setup lang="ts">
// A labelled settings group for the Appearance tab. Section titles are
// prominent with an icon; row labels inside the slot stay smaller via
// `text-xs text-muted` in SettingsAppearance.
defineProps<{
  title: string
  icon?: string
  customized?: boolean
}>()
defineEmits<{ reset: [] }>()
</script>

<template>
  <section class="border-t border-default px-1 pt-4 pb-3 first:border-t-0 first:pt-0">
    <div class="mb-2.5 flex items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-2">
        <UIcon
          v-if="icon"
          :name="icon"
          class="size-4 shrink-0 text-dimmed"
          aria-hidden="true"
        />
        <h3 class="truncate text-sm font-semibold text-highlighted">
          {{ title }}
        </h3>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <slot name="actions" />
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
    </div>
    <div class="flex flex-col gap-1">
      <slot />
    </div>
  </section>
</template>
