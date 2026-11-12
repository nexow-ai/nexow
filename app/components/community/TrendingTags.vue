<script setup lang="ts">
// What people are talking about: the hashtags used most over the last few days, as
// a swipeable chip rail under the toolbar. Tapping one filters the feed to it; the
// active tag stays first with an × (this replaces the separate "#tag" bar).
// Renders nothing until there is something to say — no empty rail.
import { useCommunityTrending } from '~/composables/community/useCommunityTrending'

const props = defineProps<{
  activeTag: string | null
}>()

const emit = defineEmits<{ select: [tag: string | null] }>()

const { t } = useI18n({ useScope: 'global' })
const { tags } = useCommunityTrending()

const chips = computed(() => {
  const active = props.activeTag?.toLowerCase() ?? null
  const list = tags.value.filter((row) => row.tag !== active).slice(0, 10)
  return active
    ? [{ tag: props.activeTag!, postCount: 0, active: true }, ...list.map((row) => ({ ...row, active: false }))]
    : list.map((row) => ({ ...row, active: false }))
})
</script>

<template>
  <div
    v-if="chips.length"
    class="trending-tags rail-x flex shrink-0 items-center gap-1.5 overflow-x-auto px-3 pb-2"
    role="list"
    :aria-label="t('community.trending.tagsLabel')"
  >
    <span class="flex shrink-0 items-center gap-1 pr-0.5 text-[11px] font-semibold text-dimmed" aria-hidden="true">
      <UIcon name="i-lucide-flame" class="size-3.5 text-orange-500" />
    </span>
    <button
      v-for="chip in chips"
      :key="chip.tag"
      type="button"
      role="listitem"
      class="group flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-[background-color,color,box-shadow] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
      :class="chip.active
        ? 'bg-primary text-inverted shadow-sm'
        : 'bg-elevated/60 text-muted ring-1 ring-inset ring-default hover:bg-elevated hover:text-highlighted'"
      :aria-pressed="chip.active"
      @click="emit('select', chip.active ? null : chip.tag)"
    >
      <span>#{{ chip.tag }}</span>
      <span
        v-if="!chip.active && chip.postCount > 1"
        class="tabular-nums text-[10px] text-dimmed group-hover:text-muted"
      >{{ chip.postCount }}</span>
      <UIcon v-if="chip.active" name="i-lucide-x" class="size-3" :aria-label="t('community.feed.clearTag')" />
    </button>
  </div>
</template>
