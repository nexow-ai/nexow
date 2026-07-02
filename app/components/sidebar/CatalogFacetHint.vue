<script setup lang="ts">
// Rich hover card for catalog facet chips. UTooltip truncates and is meant for
// short labels; UPopover in hover mode fits icon + title + full description.
defineProps<{
  label: string
  description: string
  icon?: string
  /** Matching venue count shown beside the popover title. */
  count?: number
}>()

const popoverContent = { side: 'bottom' as const, align: 'start' as const, sideOffset: 6 }
</script>

<template>
  <UPopover
    mode="hover"
    enable-touch
    :open-delay="300"
    :close-delay="100"
    :content="popoverContent"
    :ui="{ content: 'max-w-72 p-0' }"
  >
    <slot />

    <template #content>
      <div class="flex flex-col gap-1.5 p-2.5">
        <div class="flex items-center gap-1.5">
          <UIcon v-if="icon" :name="icon" class="size-3.5 shrink-0 text-primary" />
          <span class="text-xs font-medium text-highlighted">{{ label }}</span>
          <span v-if="count != null" class="text-[10px] tabular-nums text-dimmed">{{ count }}</span>
        </div>
        <p class="text-[11px] leading-snug text-muted">{{ description }}</p>
      </div>
    </template>
  </UPopover>
</template>
