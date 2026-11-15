<script setup lang="ts">
// Discover's control row:
//
//   [ ▦ ▶ ]  [ 🌐 Everyone ▾ ]  #filters          [ ✎ New post ]
//    view     scope (signed-in)  host slot          compose (signed-in)
//
// Two views — the Mosaic of phone-shaped cards and the TikTok-style reels. What the feed
// is narrowed TO (Only widgets, a hashtag, a category picked in Search) is the filter rail
// under this row. A host can move controls into the row through the `filters` slot,
// which sits right after the scope. The community panel puts the Only widgets switch
// there. The slot gets `compact` when the row is narrower than COMPACT_BELOW, so its
// controls can drop their labels.
import type { FeedScope, FeedView } from '~/composables/community/useCommunityFeed'

const props = withDefaults(defineProps<{
  view: FeedView
  scope: FeedScope
  /** Scope + compose need an account. */
  authed?: boolean
  /** Hide the view switcher (a page that is always one view). */
  hideViews?: boolean
  /** Hide the New post button (a host without a compose dialog). */
  hideCompose?: boolean
}>(), {
  authed: false,
  hideViews: false,
  hideCompose: false
})

const emit = defineEmits<{
  'update:view': [value: FeedView]
  'update:scope': [value: FeedScope]
  compose: []
}>()

const { t } = useI18n({ useScope: 'global' })

const VIEWS = [
  { value: 'explore', icon: 'i-lucide-layout-dashboard', labelKey: 'community.filters.mosaic' },
  { value: 'reels', icon: 'i-lucide-smartphone', labelKey: 'community.filters.reels' }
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

const viewIndex = computed(() => Math.max(0, VIEWS.findIndex((v) => v.value === props.view)))

// Below this width (px) the row can't hold the slot's labels next to everything else.
const COMPACT_BELOW = 448
const root = ref<HTMLElement | null>(null)
const width = ref(0)
let resizeObserver: ResizeObserver | null = null
onMounted(() => {
  if (!root.value || typeof ResizeObserver === 'undefined') return
  width.value = root.value.clientWidth
  resizeObserver = new ResizeObserver(() => {
    width.value = root.value?.clientWidth ?? 0
  })
  resizeObserver.observe(root.value)
})
onBeforeUnmount(() => resizeObserver?.disconnect())
// 0 = not measured yet (or a hidden panel): keep the full labels rather than guess.
const compact = computed(() => width.value > 0 && width.value < COMPACT_BELOW)
</script>

<template>
  <div ref="root" class="discover-toolbar @container/discover flex shrink-0 items-center gap-1.5 px-3 py-2">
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
          :data-testid="`discover-view-${item.value}`"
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

    <slot name="filters" :compact="compact" />

    <div class="flex-1" />

    <slot name="trailing" />

    <UButton
      v-if="authed && !hideCompose"
      icon="i-lucide-pen-line"
      color="primary"
      variant="soft"
      size="sm"
      class="shrink-0 rounded-full"
      :aria-label="t('community.toolbar.newPost')"
      data-testid="discover-new-post"
      @click="emit('compose')"
    >
      <span class="hidden @xs/discover:inline">{{ t('community.toolbar.newPost') }}</span>
    </UButton>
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
