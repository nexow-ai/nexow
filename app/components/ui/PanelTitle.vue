<script setup lang="ts">
// The title block of a panel's header. As a side panel: icon + name, as it always
// was. As a page of the app shell (usePanelPage): an icon tile, the name at page
// size and the panel's one-line description (header.descriptions.<id>, the same
// line the signed-out page shows).
const props = defineProps<{ icon: string, title: string, panelId: string }>()
defineSlots<{ default?: () => unknown }>()

const { t, te } = useI18n({ useScope: 'global' })
const panelPage = usePanelPage()
const description = computed(() => {
  const key = `header.descriptions.${props.panelId}`
  return te(key) ? t(key) : ''
})
</script>

<template>
  <div v-if="panelPage.page" class="flex min-w-0 items-center gap-3" data-panel-title>
    <span class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/15">
      <UIcon :name="icon" class="size-5" />
    </span>
    <div class="flex min-w-0 flex-col">
      <div class="flex min-w-0 items-center gap-2">
        <span class="truncate text-lg font-semibold leading-tight text-highlighted xl:text-xl">{{ title }}</span>
        <slot />
      </div>
      <span v-if="description" class="hidden truncate text-xs text-muted sm:block">{{ description }}</span>
    </div>
  </div>
  <div v-else class="flex min-w-0 items-center gap-2" data-panel-title>
    <UIcon :name="icon" class="size-4 shrink-0 text-muted" />
    <span class="truncate text-sm font-semibold text-highlighted">{{ title }}</span>
    <slot />
  </div>
</template>
