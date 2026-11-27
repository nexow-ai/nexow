<script setup lang="ts">
// The title block of a panel's header: icon + name. As a page of the app shell
// (usePanelPage) there is no title — the app's sidebar already says where you are —
// only the slot (a status dot) stays, beside the header's actions.
defineProps<{ icon: string, title: string, panelId: string }>()
defineSlots<{ default?: () => unknown }>()

const panelPage = usePanelPage()
</script>

<template>
  <div v-if="panelPage.page" class="flex items-center" data-panel-title>
    <slot />
  </div>
  <div v-else class="flex min-w-0 items-center gap-2" data-panel-title>
    <UIcon :name="icon" class="size-4 shrink-0 text-muted" />
    <span class="truncate text-sm font-semibold text-highlighted">{{ title }}</span>
    <slot />
  </div>
</template>
