<script setup lang="ts">
import type { FeedView } from '~/composables/community/useCommunityFeed'

defineProps<{
  modelValue: FeedView
}>()

const emit = defineEmits<{ 'update:modelValue': [value: FeedView] }>()

const { t } = useI18n({ useScope: 'global' })

const items = computed(() => [
  { value: 'all' as const, label: t('community.filters.all'), icon: 'i-lucide-layout-list' },
  { value: 'explore' as const, label: t('community.filters.explore'), icon: 'i-lucide-compass' },
  { value: 'image' as const, label: t('community.filters.images'), icon: 'i-lucide-image' },
  { value: 'video' as const, label: t('community.filters.videos'), icon: 'i-lucide-video' },
  { value: 'widget' as const, label: t('community.filters.widgets'), icon: 'i-lucide-box' }
])
</script>

<template>
  <div class="shrink-0 border-b border-default px-2 py-1.5">
    <UiSegmentedControl
      fill
      :model-value="modelValue"
      :items="items"
      @update:model-value="emit('update:modelValue', $event as FeedView)"
    />
  </div>
</template>
