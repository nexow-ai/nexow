<script setup lang="ts">
// What a page of the app shell shows while its panel boots: its own outline — the
// title bar with the real title, the tab row (or the side list), then rows or a grid
// of placeholder cards — rather than a spinner in an empty page. When the panel lands
// it replaces this in place, so nothing jumps.
const props = defineProps<{
  title: string
  icon?: string
  /** Tabs as a side list (Settings, Account) instead of a top row. */
  sidenav?: boolean
  /** A grid of cards (Marketplace, Widgets, Connectors) instead of rows. */
  grid?: boolean
}>()
</script>

<template>
  <div class="flex h-full min-h-0 w-full flex-col" aria-busy="true" data-shell="page-skeleton">
    <div class="flex h-14 shrink-0 items-center gap-2 border-b border-default px-5">
      <UIcon v-if="props.icon" :name="props.icon" class="size-4 text-muted" />
      <span class="text-base font-semibold text-highlighted">{{ props.title }}</span>
    </div>
    <div class="flex min-h-0 flex-1">
      <div v-if="props.sidenav" class="hidden w-56 shrink-0 flex-col gap-1.5 border-r border-default p-3 md:flex">
        <USkeleton v-for="i in 5" :key="i" class="h-9 w-full rounded-lg" />
      </div>
      <div class="flex min-w-0 flex-1 flex-col gap-3 p-4">
        <div v-if="!props.sidenav" class="flex gap-2">
          <USkeleton v-for="i in 4" :key="i" class="h-7 w-20 rounded-full" />
        </div>
        <div v-if="props.grid" class="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3">
          <USkeleton v-for="i in 8" :key="i" class="h-36 rounded-xl" />
        </div>
        <template v-else>
          <div v-for="i in 6" :key="i" class="flex items-center gap-3">
            <div class="flex flex-1 flex-col gap-1.5">
              <USkeleton class="h-3 w-40 rounded-full" />
              <USkeleton class="h-2.5 w-[70%] rounded-full" />
            </div>
            <USkeleton class="h-6 w-11 rounded-full" />
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
