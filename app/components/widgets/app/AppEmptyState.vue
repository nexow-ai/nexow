<script setup lang="ts">
// The Data / Backend tabs' "nothing to show here, and here is why" block: an icon in a
// soft disc, a title, one line of reason, and the action that fixes it (Deploy, Retry,
// Open Backend tab) in the slot. Centered in whatever room the tab has.
withDefaults(defineProps<{
  icon: string
  title: string
  description?: string | null
  tone?: 'neutral' | 'error'
}>(), { description: null, tone: 'neutral' })
</script>

<template>
  <div class="app-empty-state flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 py-6 text-center" :data-tone="tone">
    <span
      class="grid size-10 place-items-center rounded-full"
      :class="tone === 'error' ? 'bg-error/10 text-error' : 'bg-elevated text-muted'"
    >
      <UIcon :name="icon" class="size-5" />
    </span>
    <p class="text-sm font-medium text-highlighted">{{ title }}</p>
    <p
      v-if="description"
      class="max-w-sm text-[11px] leading-snug"
      :class="tone === 'error' ? 'break-words font-mono text-error/90' : 'text-muted'"
    >{{ description }}</p>
    <div v-if="$slots.default" class="mt-1 flex flex-wrap items-center justify-center gap-1.5">
      <slot />
    </div>
  </div>
</template>
