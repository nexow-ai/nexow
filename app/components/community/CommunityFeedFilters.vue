<script setup lang="ts">
import type { FeedFilter } from '~/composables/community/useCommunityFeed'

defineProps<{
  modelValue: FeedFilter
}>()

const emit = defineEmits<{ 'update:modelValue': [value: FeedFilter] }>()

const { t } = useI18n({ useScope: 'global' })

const items = computed(() => [
  { value: 'all' as const, label: t('community.filters.all'), icon: 'i-lucide-layout-list' },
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
      @update:model-value="emit('update:modelValue', $event as FeedFilter)"
    />
  </div>
</template>
