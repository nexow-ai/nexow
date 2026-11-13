<script setup lang="ts">
// One block of the Backend tab — Jobs, Runs, Routes, Secrets, Members all take this
// shape: an icon, a title and a count in a header row, room for actions on the right,
// and the body under a hairline. One card per concern, so a long tab scans by heading.
defineProps<{
  icon: string
  title: string
  /** Shown as a pill after the title; omitted when null/undefined. */
  count?: number | null
}>()
</script>

<template>
  <section class="app-section overflow-hidden rounded-lg border border-default bg-default/60">
    <header class="flex min-h-8 items-center gap-2 border-b border-default/70 px-2.5 py-1">
      <UIcon :name="icon" class="size-3.5 shrink-0 text-muted" />
      <h3 class="truncate text-xs font-semibold text-highlighted">{{ title }}</h3>
      <span
        v-if="count !== null && count !== undefined"
        class="app-section-count rounded-full bg-elevated px-1.5 text-[10px] font-medium tabular-nums text-muted"
      >{{ count }}</span>
      <div class="ml-auto flex shrink-0 items-center gap-1">
        <slot name="actions" />
      </div>
    </header>
    <div class="flex flex-col gap-1.5 p-2">
      <slot />
    </div>
  </section>
</template>
