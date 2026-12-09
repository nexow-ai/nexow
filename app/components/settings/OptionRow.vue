<script setup lang="ts">
// One settings row inside a grouped card: title + one-line description on the
// left, the control on the right, vertically centred. Rows stack inside a
// `divide-y` card so every row has the same rhythm and a hairline between them.
//
// Slots:
//   default  the control (a switch, a button) — right side, never wraps above
//   note     an extra line under the description (e.g. why push is blocked)
defineProps<{
  title: string
  description?: string
  icon?: string
  /** Indent a child row (push topics under the push switch). */
  nested?: boolean
}>()
</script>

<template>
  <div class="option-row flex min-h-14 items-center gap-3 px-4 py-3" :class="{ 'ps-11': nested }">
    <UIcon v-if="icon" :name="icon" class="size-[18px] shrink-0 text-muted" />
    <div class="min-w-0 flex-1">
      <p class="text-sm font-medium text-highlighted">{{ title }}</p>
      <p v-if="description" class="mt-0.5 text-xs leading-snug text-muted">{{ description }}</p>
      <slot name="note" />
    </div>
    <div v-if="$slots.default" class="flex shrink-0 items-center gap-2">
      <slot />
    </div>
  </div>
</template>
