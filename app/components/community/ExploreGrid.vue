<script setup lang="ts">
// The Discover Mosaic: Pinterest-style masonry over the feed — columns of cards with
// varied heights (photos, videos, widgets, links, quotes), sized AUTOMATICALLY from
// each post (~/utils/community/masonry). There is no resize grip: card sizes are a
// layout decision, not a chore. The column count follows the width the mosaic
// actually has — two in the side panel, up to six on a wide sheet or page.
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
import { cardHeight, placeColumns } from '~/utils/community/masonry'
import { useGridColumns } from '~/composables/marketplace/useGridColumns'
import { useCommunityTrending } from '~/composables/community/useCommunityTrending'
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
}>(), {
  emptyActionLabel: undefined,
  freshIds: null,
  bandAfter: 12
})

const slots = useSlots()
const { posts: trendingPosts } = useCommunityTrending()
const trendingIds = computed(() => new Set(trendingPosts.value.slice(0, 10).map((p) => p.id)))

const emit = defineEmits<{
  (e: 'load-more'): void
  (e: 'follow', post: CommunityFeedItem): void
  (e: 'empty-action'): void
}>()

/** Id of the post open in the big modal; null = closed. Exposed as a model so
 *  the parent can mirror it into the URL (?post=<id> deep links). */
const focused = defineModel<string | null>('focused', { default: null })

const { t } = useI18n({ useScope: 'global' })
const { isPhone } = usePhoneLayout()
const { openMarketItem } = useMarketplacePanel()

// --- Columns: from the width the mosaic really has (panel strip vs sheet vs page). ---
const scroller = ref<HTMLElement | null>(null)
const { columns: fitted } = useGridColumns(scroller, { minCardPx: 176, gapPx: 8, max: 6 })
const columns = computed(() => Math.max(2, fitted.value))

/** The masonry splits around the full-width band, so the band never sits inside a
 *  column (and the cards after it start level again). */
const segments = computed(() => {
  const at = props.bandAfter
  const split = !!slots.band && props.items.length > at
  const parts = split
    ? [
        { key: 'head', items: props.items.slice(0, at) },
        { key: 'band', items: [] as CommunityFeedItem[] },
        { key: 'tail', items: props.items.slice(at) }
      ]
    : [{ key: 'all', items: props.items }]
  return parts.map((part) => ({
    ...part,
    // Card gap ≈ 8px of a ~180px column.
    columns: part.key === 'band' ? [] : placeColumns(part.items, columns.value, cardHeight, 0.045),
    offset: part.key === 'tail' ? at : 0
  }))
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

function openPost(item: CommunityFeedItem) {
  if (isPhone.value) {
    void navigateTo({ path: publicPostPath(item.id), query: { from: 'discover' } })
    return
  }
  // Same modal the Marketplace catalogue opens — taller live preview, install/
  // buy, room, activity. Legacy shares without a listing stay on the post modal.
  const listingId = postListingAssetId(item)
  if (listingId) {
    openMarketItem(listingId)
    return
  }
  focused.value = item.id
}

watch(focused, (id) => {
  if (!id || !isPhone.value) return
  focused.value = null
  void navigateTo({ path: publicPostPath(id), query: { from: 'discover' } })
})

// The post open in the modal. A deep-linked `focused` id simply waits until
// the feed window contains it (the modal opens once it loads).
const focusedItem = computed(() =>
  focused.value ? props.items.find((item) => item.id === focused.value) ?? null : null
)

// Deep links (`?post=<id>`) set `focused` before we know whether the post is a
// marketplace listing. Once the feed row lands, hand listings to AssetPage.
watch(focusedItem, (item) => {
  if (!item || isPhone.value) return
  const listingId = postListingAssetId(item)
  if (!listingId) return
  focused.value = null
  openMarketItem(listingId)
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

function authorName(item: CommunityFeedItem): string {
  return item.author_display_name || item.author_username || ''
}

/** Skeleton column heights (in px) — a masonry-shaped ghost while the first page loads. */
const GHOST_HEIGHTS = [220, 160, 250, 190, 140, 230, 180, 210, 170]
const ghostColumns = computed(() => placeColumns(GHOST_HEIGHTS, columns.value, (h) => h))
</script>

<template>
  <!-- Mosaic -->
  <div ref="scroller" class="explore-scroller h-full overflow-y-auto overscroll-contain" data-explore-scroller>
    <slot name="top" />

    <div v-if="loading && !items.length" class="flex gap-2 px-2 py-1">
      <div v-for="(col, c) in ghostColumns" :key="c" class="flex min-w-0 flex-1 flex-col gap-2">
        <USkeleton
          v-for="(height, n) in col"
          :key="n"
          class="mosaic-ghost w-full rounded-2xl"
          :style="{ height: `${height}px`, animationDelay: `${(c * 3 + n) * 90}ms` }"
        />
      </div>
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
          class="masonry flex items-start gap-2 px-2"
          :class="segment.key === 'tail' ? 'pb-2' : 'py-1'"
          data-testid="mosaic-masonry"
        >
          <div
            v-for="(column, c) in segment.columns"
            :key="c"
            class="flex min-w-0 flex-1 flex-col gap-2"
            data-testid="mosaic-column"
          >
            <CommunityMosaicCard
              v-for="item in column"
              :key="item.id"
              :item="item"
              :index="indexById.get(item.id) ?? 0"
              :fresh="freshIds?.has(item.id) ?? false"
              :trending="trendingIds.has(item.id)"
              :backfill-post-id="backfillIdFor(item)"
              @open="openPost(item)"
              @comment="openPost(item)"
            />
          </div>
        </div>
      </template>

      <div ref="sentinel" class="h-px" />
      <div v-if="loadingMore" class="flex justify-center py-4">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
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
    show-follow
    :following="focusedItem?.following_author ?? false"
    @update:open="(value: boolean) => { if (!value) focused = null }"
    @follow="focusedItem && emit('follow', focusedItem)"
  />
</template>

<style scoped>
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
  .mosaic-ghost {
    animation: none;
  }
}
</style>
