<script setup lang="ts">
// The title block of a panel's header: icon + name, and whatever rides beside it
// (a status dot).
defineProps<{ icon: string, title: string, panelId: string }>()
defineSlots<{ default?: () => unknown }>()
</script>

<template>
  <div class="flex min-w-0 items-center gap-2" data-panel-title>
    <UIcon :name="icon" class="size-4 shrink-0 text-muted" />
    <span class="truncate text-sm font-semibold text-highlighted">{{ title }}</span>
    <slot />
  </div>
</template>
