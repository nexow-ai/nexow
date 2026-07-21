<script setup lang="ts">
import type { FeedView } from '~/composables/community/useCommunityFeed'

const props = defineProps<{
  modelValue: FeedView
}>()

const emit = defineEmits<{ 'update:modelValue': [value: FeedView] }>()

const { t } = useI18n({ useScope: 'global' })

const items = computed(() => [
  { value: 'explore' as const, label: t('community.filters.discover'), icon: 'i-lucide-compass' },
  { value: 'all' as const, label: t('community.filters.all'), icon: 'i-lucide-layout-list' },
  { value: 'image' as const, label: t('community.filters.images'), icon: 'i-lucide-image' },
  { value: 'video' as const, label: t('community.filters.videos'), icon: 'i-lucide-video' },
  { value: 'widget' as const, label: t('community.filters.widgets'), icon: 'i-lucide-box' }
])

function itemClass(value: FeedView): string {
  return value === props.modelValue
    ? 'bg-elevated text-highlighted shadow-xs ring-1 ring-inset ring-accented'
    : 'text-muted hover:bg-elevated/70 hover:text-highlighted'
}
</script>

<template>
  <div class="shrink-0 px-3 py-2">
    <div class="flex items-center gap-1.5 overflow-x-auto sm:justify-center">
      <button
        v-for="item in items"
        :key="item.value"
        type="button"
        class="flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        :class="itemClass(item.value)"
        :aria-pressed="item.value === modelValue"
        @click="emit('update:modelValue', item.value)"
      >
        <UIcon :name="item.icon" class="size-3.5 shrink-0" />
        <span>{{ item.label }}</span>
      </button>
    </div>
  </div>
</template>
