<script setup lang="ts">
// The Discover Mosaic: a grid of PHONE-SHAPED cards (9:16), each filled edge to edge
// by its post — photos, videos, widgets (their picture, or the widget itself running
// at phone size), links, quotes — with the post's details on a frosted-glass panel
// that fades in on hover (CommunityMosaicCard). Every card is the same size, so the
// grid reads in rows, left to right. There is no resize grip. The column count follows
// the width the mosaic actually has — two in the side panel, up to six on a wide sheet.
//
// Clicking a card opens the FULL POST in a big modal over the grid (media carousel,
// live widget, reactions, comments); marketplace-backed posts open the listing page
// instead so they match the catalogue; phones go to the permalink. Cmd/middle-click
// opens the permalink. The grid pages through the feed via a bottom sentinel.
//
// Live: every card carries a ReactionBurst (listening only while on screen), posts
// that just arrived from the "new posts" pill glow in, trending posts wear a flame.
// Full-width bands (trending on top, people to follow after the first dozen cards)
// come in through slots.
import { publicPostPath } from '~/utils/community/postUrl'
import { postListingAssetId } from '~/utils/community/postAssetId'
import { useGridColumns } from '~/composables/marketplace/useGridColumns'
import { useCommunityTrending } from '~/composables/community/useCommunityTrending'
import { SHAPE_CHOICE_MIN_PX, type PostShape } from '~/composables/community/useCommunityPostShape'
import type { CommunityFeedItem } from '~/types/profileFeed'

const props = withDefaults(defineProps<{
  items: CommunityFeedItem[]
  loading: boolean
  loadingMore: boolean
  done: boolean
  emptyText: string
  /** When set, the empty state offers this as a call to action (see `empty-action`). */
  emptyActionLabel?: string
  /** Posts that just arrived live — their cards glow in. */
  freshIds?: ReadonlySet<string> | null
  /** The `band` slot renders as a full-width row after this many cards. */
  bandAfter?: number
  /** Where a phone's permalink sends Back (`?from=`); null = plain history back.
   *  A profile's Widgets tab reuses this grid and is not Discover. */
  from?: 'discover' | null
  /** Every post here is the viewer's own and the parent owns the feed store (a
   *  profile's own Posts tab): the open post offers pin, and delete is handed up. */
  editable?: boolean
  /** The host scrolls, not the grid (a profile's Posts tab):
   *  the mosaic lays out at its full height inside the host's own scroller. Without
   *  this the root stays a scroll container that never scrolls (`h-full` resolves to
   *  auto there) yet still carries `overscroll-contain` — and a wheel or a swipe
   *  over the cards is then swallowed instead of scrolling the host. */
  embedded?: boolean
  /** The host shows the phone / desktop choice itself (in its toolbar, by name):
   *  do not float the grid's own pair of icons over the cards. */
  hideShapeTabs?: boolean
}>(), {
  hideShapeTabs: false,
  emptyActionLabel: undefined,
  freshIds: null,
  bandAfter: 12,
  from: 'discover',
  editable: false,
  embedded: false
})

const slots = useSlots()
const { posts: trendingPosts } = useCommunityTrending()
const trendingIds = computed(() => new Set(trendingPosts.value.slice(0, 10).map((p) => p.id)))

const emit = defineEmits<{
  (e: 'load-more'): void
  (e: 'follow', post: CommunityFeedItem): void
  (e: 'empty-action'): void
  (e: 'pin', post: CommunityFeedItem, pinned: boolean): void
  (e: 'delete', post: CommunityFeedItem): void
}>()

/** Id of the post open in the big modal; null = closed. Exposed as a model so
 *  the parent can mirror it into the URL (?post=<id> deep links). */
const focused = defineModel<string | null>('focused', { default: null })

const { t } = useI18n({ useScope: 'global' })
const { isPhone } = usePhoneLayout()
const { openMarketItem } = useMarketplacePanel()

// --- Columns: from the width the mosaic really has (panel strip vs sheet vs page). ---
const scroller = ref<HTMLElement | null>(null)
const { columns: fitted, width: gridWidth } = useGridColumns(scroller, { minCardPx: 168, gapPx: 8, max: 6 })
// Phone = tall 9:16 tiles; Desktop = wide 16:9 tiles, so posts read more horizontally
// (fewer, bigger columns). Shared + remembered on this device (see the composable).
const { shape: chosenShape, setShape } = useCommunityPostShape(gridWidth)
// A host that shows the choice itself (hideShapeTabs) only offers it where there is
// room for it (SHAPE_CHOICE_MIN_PX): below that the grid is two columns of phone
// tiles, whatever was chosen on a wider sheet — otherwise a narrow panel would be
// stuck on one wide tile per row with no control in sight to change it.
const shape = computed<PostShape>(() =>
  props.hideShapeTabs && gridWidth.value > 0 && gridWidth.value < SHAPE_CHOICE_MIN_PX ? 'phone' : chosenShape.value
)
const shapeTabs = computed(() => [
  { value: 'phone' as const, icon: 'i-lucide-smartphone', label: t('community.feed.shape.phone') },
  { value: 'desktop' as const, icon: 'i-lucide-monitor', label: t('community.feed.shape.desktop') }
])
const columns = computed(() => shape.value === 'desktop'
  ? Math.max(1, Math.floor((fitted.value + 1) / 2))
  : Math.max(2, fitted.value))
const gridStyle = computed(() => ({ gridTemplateColumns: `repeat(${columns.value}, minmax(0, 1fr))` }))

/** The grid splits around the full-width band (people to follow) after a dozen cards. */
const segments = computed(() => {
  const at = props.bandAfter
  if (!slots.band || props.items.length <= at) return [{ key: 'all', items: props.items }]
  return [
    { key: 'head', items: props.items.slice(0, at) },
    { key: 'band', items: [] as CommunityFeedItem[] },
    { key: 'tail', items: props.items.slice(at) }
  ]
})

/** Where each post sits in the feed, for the staggered entrance. */
const indexById = computed(() => new Map(props.items.map((item, index) => [item.id, index])))

const sentinel = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting) && !props.loading && !props.loadingMore && !props.done) {
      emit('load-more')
    }
  }, { rootMargin: '400px' })
  watch(sentinel, (el, prev) => {
    if (prev) observer?.unobserve(prev)
    if (el) observer?.observe(el)
  }, { immediate: true })
})

onBeforeUnmount(() => {
  observer?.disconnect()
})

function onShapeKey(event: KeyboardEvent) {
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']
  if (!keys.includes(event.key)) return
  event.preventDefault()
  const next = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? 'phone' : 'desktop'
  setShape(next)
  const group = (event.currentTarget as HTMLElement | null)
  void nextTick(() => group?.querySelector<HTMLElement>(`[data-testid="mosaic-shape-${next}"]`)?.focus())
}

/** The post was opened from its comment button: its comments slide out with it. */
const focusedFromComment = ref(false)

function openPost(item: CommunityFeedItem, comments = false) {
  focusedFromComment.value = comments
  if (isPhone.value) {
    openPermalink(item.id)
    return
  }
  // Same modal the Marketplace catalogue opens — taller live preview, install/
  // buy, room, activity. Legacy shares without a listing stay on the post modal,
  // and so does every post on your own profile: the post modal is where its pin
  // and delete are.
  const listingId = postListingAssetId(item)
  if (listingId && !props.editable) {
    // A post is opened to USE what it shares: a widget goes straight on the stage.
    openMarketItem(listingId, { try: item.kind === 'widget', comments })
    return
  }
  focused.value = item.id
}

function openPermalink(id: string) {
  void navigateTo({ path: publicPostPath(id), query: props.from ? { from: props.from } : undefined })
}

watch(focused, (id) => {
  if (!id || !isPhone.value) return
  focused.value = null
  openPermalink(id)
})

// The post open in the modal. A deep-linked `focused` id simply waits until
// the feed window contains it (the modal opens once it loads).
const focusedItem = computed(() =>
  focused.value ? props.items.find((item) => item.id === focused.value) ?? null : null
)

// Deep links (`?post=<id>`) set `focused` before we know whether the post is a
// marketplace listing. Once the feed row lands, hand listings to AssetPage.
watch(focusedItem, (item) => {
  if (!item || isPhone.value || props.editable) return
  const listingId = postListingAssetId(item)
  if (!listingId) return
  focused.value = null
  openMarketItem(listingId, { try: item.kind === 'widget' })
})

// A widget post of the viewer's OWN that predates thumbnail capture: this card is
// the only place a picture for it can still be taken (rendering a widget needs a
// browser). Everyone else's posts, and any post that already has a picture, pass
// null — the preview then does nothing.
const { userId } = useAuth()
function backfillIdFor(item: CommunityFeedItem): string | null {
  if (item.artifact?.thumbnail || !userId.value) return null
  return item.profile_id === userId.value ? item.id : null
}

/** The parent confirms and deletes; the modal closes first so it is not left
 *  showing a post that is about to disappear. */
function onDelete(item: CommunityFeedItem) {
  focused.value = null
  emit('delete', item)
}

function authorName(item: CommunityFeedItem): string {
  return item.author_display_name || item.author_username || ''
}

/** Ghost cards while the first page loads: two rows of the real grid. */
const ghostCount = computed(() => columns.value * 2)
</script>

<template>
  <!-- Mosaic -->
  <div
    ref="scroller"
    class="explore-scroller"
    :class="embedded ? '' : 'h-full overflow-y-auto overscroll-contain'"
    :data-explore-scroller="embedded ? undefined : ''"
    :data-embedded="embedded ? '' : undefined"
  >
    <!-- Glassy phone / desktop tabs, pinned to the top right while the grid scrolls
         (embedded they sit at the top of the mosaic: the host has its own sticky bar). -->
    <div v-if="!hideShapeTabs" class="z-30 h-0" :class="embedded ? 'relative' : 'sticky top-0'">
      <div
        class="shape-tabs absolute right-2 top-2 flex items-center gap-0.5 rounded-full p-0.5"
        role="tablist"
        :aria-label="t('community.feed.shape.label')"
        data-testid="mosaic-shape-tabs"
        @keydown="onShapeKey"
      >
        <button
          v-for="tab in shapeTabs"
          :key="tab.value"
          type="button"
          role="tab"
          :aria-selected="shape === tab.value"
          :tabindex="shape === tab.value ? 0 : -1"
          :aria-label="tab.label"
          :title="tab.label"
          class="shape-tab flex size-7 items-center justify-center rounded-full transition-colors"
          :class="shape === tab.value ? 'is-active' : ''"
          :data-testid="`mosaic-shape-${tab.value}`"
          @click="setShape(tab.value)"
        >
          <UIcon :name="tab.icon" class="size-4" />
        </button>
      </div>
    </div>

    <slot name="top" />

    <div v-if="loading && !items.length" class="grid gap-2 px-2 py-1" :style="gridStyle">
      <USkeleton
        v-for="n in ghostCount"
        :key="n"
        class="mosaic-ghost w-full rounded-2xl"
        :class="shape === 'desktop' ? 'aspect-video' : 'aspect-[9/16]'"
        :style="{ animationDelay: `${n * 90}ms` }"
      />
    </div>

    <div v-else-if="!items.length" class="flex flex-col items-center justify-center gap-2 px-8 py-12 text-center">
      <span class="flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/20 to-primary/5 text-primary">
        <UIcon name="i-lucide-layout-dashboard" class="size-7" />
      </span>
      <p class="max-w-64 text-sm text-muted">{{ emptyText }}</p>
      <UButton
        v-if="emptyActionLabel"
        icon="i-lucide-user-search"
        color="primary"
        variant="soft"
        size="xs"
        class="mt-1 rounded-full"
        @click="emit('empty-action')"
      >
        {{ emptyActionLabel }}
      </UButton>
    </div>

    <template v-else>
      <template v-for="segment in segments" :key="segment.key">
        <div v-if="segment.key === 'band'" class="py-3">
          <slot name="band" />
        </div>
        <div
          v-else
          :key="`${segment.key}-${shape}`"
          class="mosaic-fade grid gap-2 px-2"
          :class="segment.key === 'tail' ? 'pb-2' : 'py-1'"
          :style="gridStyle"
          data-testid="mosaic-grid"
        >
          <CommunityMosaicCard
            v-for="item in segment.items"
            :key="item.id"
            :item="item"
            :index="indexById.get(item.id) ?? 0"
            :shape="shape"
            :fresh="freshIds?.has(item.id) ?? false"
            :trending="trendingIds.has(item.id)"
            :backfill-post-id="backfillIdFor(item)"
            @open="openPost(item)"
            @comment="openPost(item, true)"
          />
        </div>
      </template>

      <div ref="sentinel" class="h-px" />
      <div v-if="loadingMore" class="grid gap-2 px-2 py-1" :style="gridStyle" aria-busy="true">
        <USkeleton
          v-for="n in Math.min(ghostCount, 4)"
          :key="n"
          class="mosaic-ghost w-full rounded-2xl"
          :class="shape === 'desktop' ? 'aspect-video' : 'aspect-[9/16]'"
          :style="{ animationDelay: `${n * 90}ms` }"
        />
      </div>
      <div v-else-if="done" class="flex flex-col items-center gap-1 py-6 text-center">
        <span class="flex size-9 items-center justify-center rounded-full bg-elevated text-primary">
          <UIcon name="i-lucide-sparkles" class="size-4" />
        </span>
        <p class="text-[11px] text-dimmed">{{ t('community.feed.end') }}</p>
      </div>
    </template>
  </div>

  <!-- Desktop: asset-first modal — widget/media fills the stage. Mobile opens
       the permalink instead (see openPost). -->
  <CommunityPostAssetModal
    v-if="!isPhone"
    :open="!!focusedItem"
    :post="focusedItem"
    :author-name="focusedItem ? authorName(focusedItem) || t('community.post.unnamed') : ''"
    :author-username="focusedItem?.author_username"
    :author-avatar="focusedItem?.author_avatar_url"
    :author-country-code="focusedItem?.author_country_code"
    :author-accent-color="focusedItem?.author_accent_color"
    :author-profile-theme="focusedItem?.author_profile_theme"
    :show-follow="!editable"
    :following="focusedItem?.following_author ?? false"
    :editable="editable"
    :start-with-comments="focusedFromComment"
    @update:open="(value: boolean) => { if (!value) focused = null }"
    @follow="focusedItem && emit('follow', focusedItem)"
    @pin="(pinned: boolean) => focusedItem && emit('pin', focusedItem, pinned)"
    @delete="focusedItem && onDelete(focusedItem)"
  />
</template>

<style scoped>
.shape-tabs {
  background: rgb(0 0 0 / 0.38);
  backdrop-filter: blur(14px) saturate(1.4);
  -webkit-backdrop-filter: blur(14px) saturate(1.4);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.16), 0 4px 14px rgb(0 0 0 / 0.25);
}

.mosaic-fade {
  animation: mosaic-fade 260ms ease both;
}

@keyframes mosaic-fade {
  from {
    opacity: 0;
  }
}

.shape-tab {
  color: rgb(255 255 255 / 0.72);
}

.shape-tab:hover {
  color: #fff;
}

.shape-tab.is-active {
  background: rgb(255 255 255 / 0.24);
  color: #fff;
}

.mosaic-ghost {
  animation: mosaic-ghost 1.4s ease-in-out infinite;
}

@keyframes mosaic-ghost {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.5;
  }
}

@media (prefers-reduced-motion: reduce) {
  .mosaic-ghost,
  .mosaic-fade {
    animation: none;
  }
}
</style>
