<script setup lang="ts">
// Discover's one-row control strip — it replaces three stacked rows (scope pill,
// friend-tag chips, view + kind chips) that ate ~120px of a 320px column and wrapped:
//
//   [ ≡ ▦ ▶ ]  [ 🌐 Everyone ▾ ]                 [ ⚙ 2 ]
//    view        scope (signed-in)               filters (kinds, friend tags)
import type { FeedScope, FeedView } from '~/composables/community/useCommunityFeed'
import type { ContentKindFilter } from '~/utils/community/contentKindFilter'

const props = withDefaults(defineProps<{
  view: FeedView
  scope: FeedScope
  kinds: ContentKindFilter[]
  friendTag?: string | null
  /** Scope + friend tags need an account. */
  authed?: boolean
  /** Hide the view switcher (a page that is always one view). */
  hideViews?: boolean
}>(), {
  friendTag: null,
  authed: false,
  hideViews: false
})

const emit = defineEmits<{
  'update:view': [value: FeedView]
  'update:scope': [value: FeedScope]
  'update:kinds': [value: ContentKindFilter[]]
  'update:friendTag': [value: string | null]
}>()

const { t } = useI18n({ useScope: 'global' })

const VIEWS = [
  { value: 'feed', icon: 'i-lucide-rows-3', labelKey: 'community.toolbar.feed' },
  { value: 'explore', icon: 'i-lucide-layout-grid', labelKey: 'community.filters.mosaic' },
  { value: 'reels', icon: 'i-lucide-clapperboard', labelKey: 'community.filters.reels' }
] as const satisfies readonly { value: FeedView, icon: string, labelKey: string }[]

const SCOPES = [
  { value: 'discover', icon: 'i-lucide-globe', labelKey: 'community.feed.scopeEveryone' },
  { value: 'friends', icon: 'i-lucide-users', labelKey: 'community.tabs.friends' },
  { value: 'following', icon: 'i-lucide-orbit', labelKey: 'community.tabs.following' }
] as const satisfies readonly { value: FeedScope, icon: string, labelKey: string }[]

const activeScope = computed(() => SCOPES.find((s) => s.value === props.scope) ?? SCOPES[0])

const scopeItems = computed(() => [SCOPES.map((s) => ({
  label: t(s.labelKey),
  icon: s.icon,
  type: 'checkbox' as const,
  checked: props.scope === s.value,
  onSelect: () => emit('update:scope', s.value)
}))])

const activeFilters = computed(() => props.kinds.length + (props.friendTag ? 1 : 0))

function clearFilters() {
  if (props.kinds.length) emit('update:kinds', [])
  if (props.friendTag) emit('update:friendTag', null)
}

const viewIndex = computed(() => Math.max(0, VIEWS.findIndex((v) => v.value === props.view)))
</script>

<template>
  <div class="discover-toolbar flex shrink-0 items-center gap-1.5 px-3 py-2">
    <div
      v-if="!hideViews"
      class="view-switch relative inline-flex shrink-0 items-center rounded-full bg-elevated/60 p-0.5 ring-1 ring-inset ring-default"
      role="group"
      :aria-label="t('community.filters.views')"
    >
      <!-- The sliding thumb under the active view. -->
      <span
        class="view-switch__thumb pointer-events-none absolute left-0.5 top-0.5 size-7 rounded-full bg-default shadow-sm ring-1 ring-default"
        :style="{ transform: `translateX(${viewIndex * 100}%)` }"
        aria-hidden="true"
      />
      <UTooltip v-for="item in VIEWS" :key="item.value" :text="t(item.labelKey)">
        <button
          type="button"
          class="relative z-[1] flex size-7 items-center justify-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :class="item.value === view ? 'text-primary' : 'text-muted hover:text-highlighted'"
          :aria-label="t(item.labelKey)"
          :aria-pressed="item.value === view"
          @click="emit('update:view', item.value)"
        >
          <UIcon :name="item.icon" class="size-4" />
        </button>
      </UTooltip>
    </div>

    <UDropdownMenu v-if="authed" :items="scopeItems" :content="{ align: 'start' }">
      <button
        type="button"
        class="flex h-8 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-highlighted ring-1 ring-inset ring-default transition-colors hover:bg-elevated/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        :aria-label="t('community.feed.scopeLabel')"
      >
        <UIcon :name="activeScope.icon" class="size-3.5 shrink-0 text-primary" />
        <span class="truncate">{{ t(activeScope.labelKey) }}</span>
        <UIcon name="i-lucide-chevron-down" class="size-3 shrink-0 text-dimmed" />
      </button>
    </UDropdownMenu>

    <div class="flex-1" />

    <slot name="trailing" />

    <UPopover :content="{ align: 'end', sideOffset: 6 }">
      <UButton
        icon="i-lucide-sliders-horizontal"
        color="neutral"
        :variant="activeFilters ? 'soft' : 'ghost'"
        size="sm"
        class="relative rounded-full"
        :aria-label="t('community.toolbar.filters')"
      >
        <span
          v-if="activeFilters"
          class="absolute -right-0.5 -top-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-inverted"
        >{{ activeFilters }}</span>
      </UButton>
      <template #content>
        <div class="flex w-64 flex-col gap-3 p-3">
          <div class="flex items-center justify-between">
            <p class="text-xs font-semibold text-highlighted">{{ t('community.toolbar.filters') }}</p>
            <UButton
              v-if="activeFilters"
              :label="t('community.toolbar.clear')"
              color="neutral"
              variant="link"
              size="xs"
              @click="clearFilters"
            />
          </div>
          <div class="flex flex-col gap-1.5">
            <p class="text-[11px] font-medium uppercase tracking-wide text-dimmed">{{ t('community.toolbar.show') }}</p>
            <CommunityContentFilter
              :model-value="kinds"
              @update:model-value="emit('update:kinds', $event)"
            />
          </div>
          <div v-if="authed && scope === 'friends'" class="flex flex-col gap-1.5">
            <p class="text-[11px] font-medium uppercase tracking-wide text-dimmed">{{ t('community.toolbar.friendTags') }}</p>
            <CommunityFriendTagFilter
              :model-value="friendTag"
              @update:model-value="emit('update:friendTag', $event)"
            />
          </div>
        </div>
      </template>
    </UPopover>
  </div>
</template>

<style scoped>
.view-switch__thumb {
  transition: transform 260ms cubic-bezier(0.34, 1.3, 0.64, 1);
}

@media (prefers-reduced-motion: reduce) {
  .view-switch__thumb {
    transition: none;
  }
}
</style>
