<script setup lang="ts">
// The "is this data refreshing or fixed?" chip every data-bearing tile of a
// shared dashboard carries: a pulsing green LIVE for widgets that fetch in the
// visitor's sandbox, an amber SNAPSHOT + date for widgets frozen at publish
// time (they need the owner's keys). Static widgets get no chip.
import type { WidgetShareMode } from '~/types/sharedScreens'

const props = defineProps<{
  mode: WidgetShareMode
  snapshotDate?: string
  /** Comma-separated venue names for the snapshot tooltip. */
  venues?: string
  /** Solid background when floating over widget content (headerless tiles). */
  overlay?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })

const title = computed(() =>
  props.mode === 'live'
    ? t('screens.share.viewer.liveHint')
    : props.venues
      ? t('screens.share.viewer.snapshotHintVenues', { venues: props.venues })
      : t('screens.share.viewer.snapshotHint')
)
</script>

<template>
  <span
    v-if="mode !== 'static'"
    :title="title"
    class="inline-flex select-none items-center gap-1 rounded-full px-1.5 py-px text-[10px] font-medium leading-4"
    :class="[
      mode === 'live' ? 'text-success' : 'text-warning',
      overlay ? 'border border-default bg-default/90 backdrop-blur-sm' : 'bg-transparent'
    ]"
  >
    <span
      v-if="mode === 'live'"
      class="relative flex size-1.5"
    >
      <span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-success/60" />
      <span class="relative inline-flex size-1.5 rounded-full bg-success" />
    </span>
    <UIcon v-else name="i-lucide-camera" class="size-3" />
    <span>{{ mode === 'live' ? t('screens.share.viewer.live') : t('screens.share.viewer.snapshot', { date: snapshotDate || '' }) }}</span>
  </span>
</template>
