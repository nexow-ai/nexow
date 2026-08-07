<script setup lang="ts">
/**
 * Tip toast body: bigger TIP chip in the leading (icon) slot with a category
 * tooltip, and the tip's own icon before the title.
 */
defineProps<{
  badge: string
  category: string
  icon: string
  title: string
  description: string
}>()
</script>

<template>
  <div class="flex items-start gap-2.5">
    <UTooltip :text="category" :delay-duration="200">
      <span class="inline-flex shrink-0">
        <UBadge
          :label="badge"
          color="primary"
          variant="soft"
          size="lg"
          class="uppercase tracking-wider font-semibold"
        />
      </span>
    </UTooltip>
    <div class="min-w-0 flex-1">
      <div class="flex items-center gap-1.5">
        <UIcon :name="icon" class="size-4 shrink-0 text-highlighted" />
        <span class="min-w-0">{{ title }}</span>
      </div>
      <p class="mt-1 text-sm font-normal text-muted">
        {{ description }}
      </p>
    </div>
  </div>
</template>
