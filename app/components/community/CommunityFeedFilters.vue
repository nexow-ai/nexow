<script setup lang="ts">
// Discover chrome: exclusive Mosaic/Reels view chips, plus a pluggable
// multi-select for content kinds (Widgets / Bots / Agents / Videos / Images).
import type { FeedView } from '~/composables/community/useCommunityFeed'
import type { ContentKindFilter } from '~/utils/community/contentKindFilter'

const props = defineProps<{
  /** Active Discover view, or null when neither applies (e.g. the list page). */
  modelValue: FeedView | null
  kinds: ContentKindFilter[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: FeedView]
  'update:kinds': [value: ContentKindFilter[]]
}>()

const { t } = useI18n({ useScope: 'global' })

const views = computed(() => [
  { value: 'explore' as const, label: t('community.filters.mosaic'), icon: 'i-lucide-layout-grid' },
  { value: 'reels' as const, label: t('community.filters.reels'), icon: 'i-lucide-clapperboard' }
])

function viewClass(value: FeedView): string {
  return value === props.modelValue
    ? 'bg-elevated text-highlighted shadow-xs ring-1 ring-inset ring-accented'
    : 'text-muted hover:bg-elevated/70 hover:text-highlighted'
}
</script>

<template>
  <div class="shrink-0 px-3 py-2">
    <div class="flex flex-wrap items-center gap-1.5 sm:justify-center">
      <div
        class="flex flex-wrap items-center gap-1.5"
        role="group"
        :aria-label="t('community.filters.views')"
      >
        <button
          v-for="item in views"
          :key="item.value"
          type="button"
          class="flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :class="viewClass(item.value)"
          :aria-pressed="item.value === modelValue"
          @click="emit('update:modelValue', item.value)"
        >
          <UIcon :name="item.icon" class="size-3.5 shrink-0" />
          <span>{{ item.label }}</span>
        </button>
      </div>

      <div class="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden="true" />

      <CommunityContentFilter
        :model-value="kinds"
        @update:model-value="emit('update:kinds', $event)"
      />
    </div>
  </div>
</template>
