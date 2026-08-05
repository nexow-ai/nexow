<script setup lang="ts">
import type { FeedView } from '~/composables/community/useCommunityFeed'

const props = defineProps<{
  modelValue: FeedView
  /** In-app panel context: the Widgets chip stops filtering the feed and instead
   *  links out to the Marketplace panel (emits `open-widgets`). */
  widgetsLinkOut?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: FeedView]
  'open-widgets': []
}>()

const { t } = useI18n({ useScope: 'global' })

const items = computed(() => [
  { value: 'explore' as const, label: t('community.filters.discover'), icon: 'i-lucide-compass' },
  { value: 'all' as const, label: t('community.filters.all'), icon: 'i-lucide-layout-list' },
  { value: 'image' as const, label: t('community.filters.images'), icon: 'i-lucide-image' },
  { value: 'video' as const, label: t('community.filters.videos'), icon: 'i-lucide-video' },
  { value: 'widget' as const, label: t('community.filters.widgets'), icon: 'i-lucide-box' },
  { value: 'reels' as const, label: t('community.filters.reels'), icon: 'i-lucide-clapperboard' }
])

function isLinkOut(value: FeedView): boolean {
  return value === 'widget' && props.widgetsLinkOut === true
}

function onItemClick(value: FeedView) {
  if (isLinkOut(value)) {
    emit('open-widgets')
    return
  }
  emit('update:modelValue', value)
}

function itemClass(value: FeedView): string {
  return value === props.modelValue && !isLinkOut(value)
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
        :aria-pressed="isLinkOut(item.value) ? undefined : item.value === modelValue"
        @click="onItemClick(item.value)"
      >
        <UIcon :name="item.icon" class="size-3.5 shrink-0" />
        <span>{{ item.label }}</span>
        <UIcon
          v-if="isLinkOut(item.value)"
          name="i-lucide-arrow-up-right"
          class="size-3 shrink-0 text-dimmed"
        />
      </button>
    </div>
  </div>
</template>
