<script setup lang="ts">
// The title block of a panel's header: icon + name, and whatever rides beside it
// (a status dot). Maximized, the name is a switcher to the other panels.
defineProps<{ icon: string, title: string, panelId: string }>()
defineSlots<{ default?: () => unknown }>()
</script>

<template>
  <div class="flex min-w-0 items-center gap-2" data-panel-title>
    <!-- Maximized, the name opens the other panels (UiPanelSwitcher). -->
    <UiPanelSwitcher :panel-id="panelId">
      <span class="flex min-w-0 items-center gap-2">
        <UIcon :name="icon" class="size-4 shrink-0 text-muted" />
        <span class="truncate text-sm font-semibold text-highlighted">{{ title }}</span>
      </span>
    </UiPanelSwitcher>
    <slot />
  </div>
</template>
