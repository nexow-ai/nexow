<script setup lang="ts">
// The heading of one section of the theme editor (General, Canvas, Widgets…): its
// icon, its NAME and a chevron, the whole row being the control that folds and
// unfolds it. See ThemeEditor: the domains are sections of the page, not a second
// row of tabs.
defineProps<{
  item: { value: string, label: string, icon: string }
  open: boolean
}>()
const emit = defineEmits<{ toggle: [] }>()
</script>

<template>
  <button
    type="button"
    class="theme-section flex h-10 w-full items-center gap-2.5 border-t border-default px-3 text-left text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
    :class="open ? 'bg-primary/5 text-highlighted' : 'text-muted hover:bg-elevated/60 hover:text-highlighted'"
    :aria-expanded="open"
    :data-theme-section="item.value"
    @click="emit('toggle')"
  >
    <UIcon :name="item.icon" class="size-4 shrink-0" :class="open ? 'text-primary' : ''" />
    <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
    <UIcon
      name="i-lucide-chevron-down"
      class="size-4 shrink-0 text-dimmed transition-transform duration-200"
      :class="open ? 'rotate-180' : ''"
    />
  </button>
</template>
