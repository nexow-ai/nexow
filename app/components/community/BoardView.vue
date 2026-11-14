<script setup lang="ts">
// One moodboard rendered as the span grid (the Explore mosaic grammar): media
// covers, live sandboxed widgets, and pinned community posts hydrated live so
// they never go stale. Owner mode adds the add/upload/manage chrome; viewer
// mode is otherwise read-only and powers the public profile page.
//
// Every tile wears the PHONE CARD (main.css → "Phone cards"): the grid's base
// cell is 9:16, so a 1×1 tile is a phone and bigger spans are multiples of that
// cell. The content fills the tile edge to edge — a picture that is not ours to
// crop (a widget capture, a link preview) is fitted over a blurred copy of itself
// — and a tile that names what it is (a pinned post, a link) does so on the
// frosted glass. Live widgets keep running in their tile, unobstructed.
//
// Tiles resize on BOTH sides, but only the owner's layout is real: an owner's
// resize persists to the item rows and is what every visitor lands on, while a
// visitor's resize is a local rearrangement held in memory for this visit only.
// Nothing a visitor does is written anywhere, so the board always comes back to
// the profile's own layout — "Reset layout" gets there without a reload.
import { notify } from '~/utils/notify'
import { buildBoardScreen, MAX_BOARD_SCREEN_WIDGETS } from '~/community/boardWidgets'
import { publicPostPath } from '~/utils/community/postUrl'
import { parsePostLinkArtifact } from '~/utils/community/postLink'
import { quoteDisplay, textTileBackground } from '~/utils/community/postVisual'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'
import { clampAxis, type TileSpan } from '~/utils/community/tileSpan'
import type { HydratedPinnedPost, ProfileBoard, ProfileBoardItem } from '~/types/boards'

/** The grid's gap and padding (`gap-2 p-2`), which the resize snap and the
 *  phone-cell row height (`.board-grid` below) both have to agree on. */
const BOARD_GAP_PX = 8

const props = withDefaults(defineProps<{
  board: ProfileBoard
  items: ProfileBoardItem[]
  owner?: boolean
}>(), { owner: false })

const emit = defineEmits<{
  deleted: []
  /** Bubbles the board scroller's scroll so hosts (You tab) can collapse chrome. */
  scroll: [event: Event]
}>()

const { t } = useI18n({ useScope: 'global' })
const boardsStore = useProfileBoards()

// --- pinned posts: live hydration -------------------------------------------

const hydrated = ref<Map<string, HydratedPinnedPost>>(new Map())
watch(
  () => props.items.filter((item) => item.kind === 'post').map((item) => item.post_id).join(','),
  async () => {
    hydrated.value = await boardsStore.hydratePinnedPosts(props.items)
  },
  { immediate: true }
)

/** A pinned post as a phone card: what fills it, and what its glass says. */
interface PinnedTile {
  post: HydratedPinnedPost
  author: string
  /** The post's own photo / video — ours to crop, so it fills the tile. */
  cover: { url: string, video: boolean } | null
  /** A widget capture or link preview — fitted over a blur of itself, never cropped. */
  picture: string | null
  /** A widget's / link's own title, for the glass (empty when the art already says it). */
  title: string
  /** What the generated art says when there is no picture at all. */
  text: string
}

function excerpt(body: string | null | undefined): string {
  return (body ?? '').replace(/\s+/g, ' ').trim()
}

function toPinnedTile(post: HydratedPinnedPost): PinnedTile {
  const media = post.media[0] ?? null
  const widget = post.kind === 'widget' ? parseWidgetArtifact(post.artifact) : null
  const link = post.kind === 'link' ? parsePostLinkArtifact(post.artifact) : null
  const cover = media ? { url: media.url, video: media.media_type === 'video' } : null
  const picture = cover ? null : (widget?.thumbnail || link?.thumbnailUrl || null)
  const ownTitle = widget?.title || link?.title || ''
  const text = cover || picture ? '' : (excerpt(post.body) || ownTitle)
  return {
    post,
    author: post.author_display_name || post.author_username || t('community.post.unnamed'),
    cover,
    picture,
    title: ownTitle === text ? '' : ownTitle,
    text
  }
}

const pinnedTiles = computed(() => {
  const tiles = new Map<string, PinnedTile>()
  for (const [id, post] of hydrated.value) tiles.set(id, toPinnedTile(post))
  return tiles
})

function pinnedTile(item: ProfileBoardItem): PinnedTile | null {
  return item.post_id ? pinnedTiles.value.get(item.post_id) ?? null : null
}

/** A picture-less pin's words, sized for the cells its tile spans right now. */
function pinnedQuote(item: ProfileBoardItem, tile: PinnedTile) {
  const span = resize.spanFor(item.id)
  const cells = span.x * span.y
  return quoteDisplay(tile.text, 70 * cells, cells)
}

function openPinnedPost(post: HydratedPinnedPost) {
  void navigateTo(publicPostPath(post.id))
}

// --- tile spans --------------------------------------------------------------
// Owner spans live on the item rows; visitor spans live in this ref and die
// with the component, so the owner's layout is the only durable one.

const viewerSpans = ref<Record<string, TileSpan>>({})
const hasViewerLayout = computed(() => Object.keys(viewerSpans.value).length > 0)

/** The owner's layout — the default every visitor lands on. */
function ownerSpan(id: string): TileSpan {
  const item = props.items.find((it) => it.id === id)
  return item ? { x: clampAxis(item.span_x), y: clampAxis(item.span_y) } : { x: 1, y: 1 }
}

function committedSpan(id: string): TileSpan {
  if (!props.owner) return viewerSpans.value[id] ?? ownerSpan(id)
  return ownerSpan(id)
}

const resize = useTileResize({
  spanOf: committedSpan,
  commit: (id, span) => {
    if (!props.owner) {
      // Replace (never mutate) so the grid re-renders; nothing leaves the tab.
      viewerSpans.value = { ...viewerSpans.value, [id]: span }
      return
    }
    const item = props.items.find((it) => it.id === id)
    if (!item) return
    void boardsStore.updateItemSpan(item, span).then(({ error }) => {
      if (error && error !== 'notSignedIn') {
        notify({ level: 'error', title: t('community.boards.resizeFailed') })
      }
    })
  },
  tileSelector: '[data-board-tile]',
  gapPx: BOARD_GAP_PX,
  // Phone cells are tall, so a grip often sits on the scroller's visible bottom
  // edge — measured against the board's own scroller, it grows inward there.
  scrollerSelector: '[data-board-scroller]'
})
const { resizing, justResized } = resize

function resetViewerLayout() {
  viewerSpans.value = {}
}

// A board swap reuses this component when the key doesn't change — never carry
// one board's local rearrangement onto another's tiles.
watch(() => props.board.id, resetViewerLayout)

onBeforeUnmount(() => resize.dispose())

const COL_SPAN = { 1: '', 2: 'col-span-2', 3: 'col-span-3' } as const
const ROW_SPAN = { 1: '', 2: 'row-span-2', 3: 'row-span-3' } as const

function tileClass(item: ProfileBoardItem): string[] {
  const span = resize.spanFor(item.id)
  return [
    COL_SPAN[span.x],
    ROW_SPAN[span.y],
    resizing.value?.id === item.id ? 'tile-resizing' : '',
    justResized.value === item.id ? 'tile-settle' : ''
  ]
}

/** The phone card's one-shot entrance, staggered across the first dozen tiles. */
function tileStyle(index: number): Record<string, string> {
  return { '--d': `${Math.min(index, 11) * 35}ms` }
}

// --- owner chrome ------------------------------------------------------------

const pickerOpen = ref(false)
const linkOpen = ref(false)
const renaming = ref(false)
const renameDraft = ref('')
const confirmDelete = ref(false)
const uploading = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

const isPrivate = computed(() => props.board.visibility === 'private')
const isFeatured = computed(() => !!props.board.is_featured)

async function toggleVisibility() {
  const next = isPrivate.value ? 'public' : 'private'
  const { error } = await boardsStore.setVisibility(props.board, next)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.boards.visibilityFailed') })
  }
}

async function toggleFeatured() {
  const next = !isFeatured.value
  const { error } = await boardsStore.setFeatured(props.board, next)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.boards.featureFailed') })
  }
}

function startRename() {
  renameDraft.value = props.board.title
  renaming.value = true
}

async function saveRename() {
  const { error } = await boardsStore.renameBoard(props.board, renameDraft.value)
  if (error === 'emptyTitle') return
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.boards.renameFailed') })
    return
  }
  renaming.value = false
}

async function deleteBoard() {
  const { error } = await boardsStore.deleteBoard(props.board)
  confirmDelete.value = false
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.boards.deleteFailed') })
    return
  }
  emit('deleted')
}

async function onFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = [...(input.files ?? [])]
  input.value = ''
  if (!files.length) return
  uploading.value = true
  try {
    for (const file of files) {
      const { error } = await boardsStore.addMediaItem(props.board.id, file)
      if (error === 'unsupported') notify({ level: 'error', title: t('community.boards.unsupportedFile') })
      else if (error === 'tooLarge') notify({ level: 'error', title: t('community.boards.fileTooLarge') })
      else if (error && error !== 'notSignedIn') notify({ level: 'error', title: t('community.boards.uploadFailed') })
    }
  } finally {
    uploading.value = false
  }
}

async function removeItem(item: ProfileBoardItem) {
  const { error } = await boardsStore.removeItem(item)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.boards.removeFailed') })
  }
}

// --- board → canvas ----------------------------------------------------------

// Saved reels shouldn't be trapped in the Community panel: this builds a screen
// of players from the board's links (see app/community/boardWidgets.ts) and
// reveals the canvas, the same move the Bots panel's Monitor button makes.
const dashboards = useDashboards()
const { communityOpen } = useCommunity()
const openingOnCanvas = ref(false)

async function openOnDashboard() {
  if (openingOnCanvas.value) return
  const links = props.items.filter((item) => item.kind === 'link')
  if (!links.length) {
    notify({ level: 'info', title: t('community.boards.openOnCanvasEmpty') })
    return
  }
  openingOnCanvas.value = true
  try {
    const widgets = buildBoardScreen(props.items)
    const screenId = await dashboards.createScreenWithWidgets(props.board.title, widgets)
    if (!screenId) return
    communityOpen.value = false
    notify({
      level: 'success',
      title: t('community.boards.openOnCanvasDone', { name: props.board.title }),
      // Never let a cap pass silently — a screen missing half the board looks
      // like a bug from the outside.
      ...(links.length > MAX_BOARD_SCREEN_WIDGETS
        ? { description: t('community.boards.openOnCanvasCapped', { n: MAX_BOARD_SCREEN_WIDGETS, total: links.length }) }
        : {})
    })
  } catch (err) {
    notify({
      level: 'error',
      title: t('community.boards.openOnCanvasFailed'),
      description: err instanceof Error ? err.message : undefined
    })
  } finally {
    openingOnCanvas.value = false
  }
}

const boardMenu = computed(() => [[
  {
    label: t('community.boards.openOnCanvas'),
    icon: 'i-lucide-layout-dashboard',
    onSelect: () => { void openOnDashboard() }
  }
], [
  { label: t('community.boards.rename'), icon: 'i-lucide-pencil', onSelect: startRename },
  {
    label: isPrivate.value ? t('community.boards.makePublic') : t('community.boards.makePrivate'),
    icon: isPrivate.value ? 'i-lucide-globe' : 'i-lucide-lock',
    onSelect: () => { void toggleVisibility() }
  },
  {
    label: isFeatured.value ? t('community.boards.unfeature') : t('community.boards.feature'),
    icon: isFeatured.value ? 'i-lucide-star-off' : 'i-lucide-star',
    onSelect: () => { void toggleFeatured() }
  }
], [
  { label: t('community.boards.delete'), icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => { confirmDelete.value = true } }
]])
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <!-- Owner toolbar -->
    <div v-if="owner" class="flex shrink-0 items-center gap-1 border-b border-default px-2.5 py-1.5">
      <template v-if="renaming">
        <UInput
          v-model="renameDraft"
          size="xs"
          class="flex-1"
          :maxlength="80"
          autofocus
          @keydown.enter.prevent="saveRename"
          @keydown.escape="renaming = false"
        />
        <UButton size="xs" color="primary" :label="t('community.boards.renameSave')" @click="saveRename" />
        <UButton size="xs" color="neutral" variant="ghost" :label="t('community.boards.renameCancel')" @click="renaming = false" />
      </template>
      <template v-else>
        <UButton
          icon="i-lucide-blocks"
          size="xs"
          color="primary"
          variant="soft"
          :label="t('community.boards.addWidget')"
          @click="pickerOpen = true"
        />
        <UButton
          icon="i-lucide-image-plus"
          size="xs"
          color="neutral"
          variant="soft"
          :loading="uploading"
          :label="t('community.boards.uploadMedia')"
          @click="fileInput?.click()"
        />
        <UButton
          icon="i-lucide-link"
          size="xs"
          color="neutral"
          variant="soft"
          :label="t('community.boards.addLink')"
          @click="linkOpen = true"
        />
        <input
          ref="fileInput"
          type="file"
          accept="image/*,video/*"
          multiple
          class="hidden"
          @change="onFiles"
        >
        <span class="min-w-0 flex-1" />
        <UTooltip :text="isFeatured ? t('community.boards.featuredHint') : t('community.boards.featureHint')">
          <UButton
            :icon="isFeatured ? 'i-lucide-star' : 'i-lucide-star'"
            size="xs"
            :color="isFeatured ? 'warning' : 'neutral'"
            :variant="isFeatured ? 'soft' : 'ghost'"
            square
            :aria-label="isFeatured ? t('community.boards.unfeature') : t('community.boards.feature')"
            @click="toggleFeatured"
          />
        </UTooltip>
        <UTooltip :text="isPrivate ? t('community.boards.privateHint') : t('community.boards.publicHint')">
          <UButton
            :icon="isPrivate ? 'i-lucide-lock' : 'i-lucide-globe'"
            size="xs"
            :color="isPrivate ? 'warning' : 'neutral'"
            variant="ghost"
            square
            :aria-label="isPrivate ? t('community.boards.makePublic') : t('community.boards.makePrivate')"
            @click="toggleVisibility"
          />
        </UTooltip>
        <UDropdownMenu :items="boardMenu" :content="{ align: 'end' }">
          <UButton
            icon="i-lucide-ellipsis"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            :aria-label="t('community.boards.menu')"
          />
        </UDropdownMenu>
      </template>
    </div>

    <!-- Visitor rearrangement: local to this visit, and one click from the
         profile's own layout. -->
    <div
      v-if="!owner && hasViewerLayout"
      class="flex shrink-0 items-center gap-2 border-b border-default px-2.5 py-1.5"
    >
      <p class="min-w-0 flex-1 truncate text-[11px] text-dimmed">{{ t('community.boards.viewerLayoutHint') }}</p>
      <UButton
        icon="i-lucide-undo-2"
        size="xs"
        color="neutral"
        variant="ghost"
        :label="t('community.boards.resetLayout')"
        @click="resetViewerLayout"
      />
    </div>

    <div
      class="board-scroller min-h-0 flex-1 overflow-y-auto"
      data-board-scroller
      @scroll="emit('scroll', $event)"
    >
      <div
        v-if="!items.length"
        class="flex h-full flex-col items-center justify-center gap-2 p-8 text-center"
      >
        <UIcon name="i-lucide-layout-dashboard" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ owner ? t('community.boards.emptyOwner') : t('community.boards.emptyViewer') }}</p>
      </div>

      <div v-else class="board-grid grid grid-cols-3 gap-2 p-2 [grid-auto-flow:dense]">
        <div
          v-for="(item, index) in items"
          :key="item.id"
          data-board-tile
          class="board-tile phone-card group relative overflow-hidden rounded-2xl bg-elevated"
          :class="tileClass(item)"
          :style="tileStyle(index)"
        >
          <!-- Media: the owner's own upload, edge to edge. -->
          <img
            v-if="item.kind === 'image'"
            :src="item.url ?? undefined"
            :alt="board.title"
            class="absolute inset-0 size-full object-cover"
            loading="lazy"
          >
          <video
            v-else-if="item.kind === 'video'"
            :src="item.url ?? undefined"
            class="absolute inset-0 size-full bg-black object-cover"
            controls
            muted
            playsinline
            preload="metadata"
          />

          <!-- Live widget: keeps running in its tile. While it has no live slot
               it shows its capture, fitted over a blur of itself. -->
          <CommunityWidgetPreview
            v-else-if="item.kind === 'widget' && item.artifact"
            :post-id="`board:${item.id}`"
            :artifact="item.artifact"
            compact
            fit-picture
            class="h-full w-full"
          />

          <!-- Saved link (shared in from TikTok/Instagram/YouTube/anywhere).
               Plays in place where the provider offers an embed; always able to
               open the original. Never a copy of the media. -->
          <CommunityLinkTile v-else-if="item.kind === 'link'" :item="item" phone />

          <!-- Pinned post -->
          <template v-else-if="item.kind === 'post'">
            <button
              v-if="pinnedTile(item)"
              type="button"
              class="board-post absolute inset-0 block rounded-2xl text-left text-white"
              data-testid="board-pinned-post"
              @click="openPinnedPost(pinnedTile(item)!.post)"
            >
              <template v-if="pinnedTile(item)!.cover">
                <video
                  v-if="pinnedTile(item)!.cover!.video"
                  :src="pinnedTile(item)!.cover!.url"
                  class="absolute inset-0 size-full bg-black object-cover"
                  muted
                  playsinline
                  preload="metadata"
                />
                <img
                  v-else
                  :src="pinnedTile(item)!.cover!.url"
                  :alt="pinnedTile(item)!.author"
                  class="absolute inset-0 size-full object-cover"
                  loading="lazy"
                >
              </template>
              <template v-else-if="pinnedTile(item)!.picture">
                <img
                  :src="pinnedTile(item)!.picture!"
                  alt=""
                  aria-hidden="true"
                  class="phone-backdrop absolute inset-0 size-full object-cover"
                  loading="lazy"
                  referrerpolicy="no-referrer"
                >
                <img
                  :src="pinnedTile(item)!.picture!"
                  :alt="pinnedTile(item)!.title || pinnedTile(item)!.author"
                  class="absolute inset-0 size-full object-contain"
                  loading="lazy"
                  referrerpolicy="no-referrer"
                >
              </template>
              <!-- No picture: the words are the picture, on a colour of their own. -->
              <span
                v-else
                class="absolute inset-0 flex flex-col justify-center px-3 pb-14 pt-3"
                :style="{ background: textTileBackground(pinnedTile(item)!.post.id) }"
                data-testid="board-pinned-art"
              >
                <UIcon name="i-lucide-quote" class="mb-1.5 size-5 shrink-0 text-white/60" />
                <span
                  class="overflow-hidden break-words font-semibold drop-shadow-sm"
                  :class="pinnedQuote(item, pinnedTile(item)!).fontClass"
                >{{ pinnedQuote(item, pinnedTile(item)!).text }}</span>
              </span>

              <!-- The glass: what it is, who posted it, the likes. Its bottom row
                   leaves the corner clear for the resize grip. -->
              <span class="phone-glass absolute inset-x-2 bottom-2 flex flex-col gap-1 rounded-xl p-2" data-testid="board-pinned-glass">
                <span
                  v-if="pinnedTile(item)!.title"
                  class="line-clamp-2 text-[11px] font-semibold leading-4 drop-shadow-sm"
                >{{ pinnedTile(item)!.title }}</span>
                <span class="flex min-w-0 items-center gap-1.5 pr-6">
                  <UAvatar
                    :src="pinnedTile(item)!.post.author_avatar_url ?? undefined"
                    :alt="pinnedTile(item)!.author"
                    size="3xs"
                    class="ring-1 ring-white/40"
                  />
                  <span class="min-w-0 flex-1 truncate text-[10px] font-medium text-white/90">{{ pinnedTile(item)!.author }}</span>
                  <span class="flex shrink-0 items-center gap-0.5 text-[10px] font-semibold tabular-nums">
                    <UIcon name="i-lucide-heart" class="size-3" />
                    {{ pinnedTile(item)!.post.like_count }}
                  </span>
                </span>
              </span>
            </button>
            <div v-else class="flex h-full w-full flex-col items-center justify-center gap-1 p-3 text-center">
              <UIcon name="i-lucide-bookmark-x" class="size-5 text-dimmed" />
              <p class="text-[11px] text-dimmed">{{ t('community.boards.pinGone') }}</p>
            </div>
          </template>

          <!-- Owner tile chrome (inset clear of the card's rounded corners) -->
          <UButton
            v-if="owner"
            icon="i-lucide-x"
            size="3xs"
            color="neutral"
            variant="solid"
            square
            class="absolute right-2 top-2 z-10 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
            :aria-label="t('community.boards.removeItem')"
            @click="removeItem(item)"
          />
          <!-- Sizing grip: drag between 1×1 and 3×3, tap to cycle small →
               medium → large, arrow keys to nudge one axis. Visitors get it
               too — their layout just never leaves this tab. It sits in the
               glass's bottom-right corner, which the glass keeps clear. -->
          <CommunityTileResizeGrip
            class="absolute bottom-2.5 right-2.5 z-10 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            @resize-start="resize.start(item.id, $event)"
            @resize="resize.move($event)"
            @resize-end="resize.end(item.id, $event)"
            @tap="resize.cycle(item.id)"
            @step="resize.step(item.id, $event)"
          />
        </div>
      </div>
    </div>

    <CommunityBoardWidgetPicker v-if="owner" v-model:open="pickerOpen" :board-id="board.id" />
    <CommunityBoardLinkModal v-if="owner" v-model:open="linkOpen" :board="board" />
    <UiConfirmModal
      v-if="owner"
      v-model:open="confirmDelete"
      :title="t('community.boards.deleteConfirmTitle')"
      :description="t('community.boards.deleteConfirmBody', { board: board.title })"
      :confirm-label="t('community.boards.delete')"
      @confirm="deleteBoard"
    />
  </div>
</template>

<style scoped>
.board-scroller {
  container-type: inline-size;
}

/* The base cell is a PHONE. One column is the scroller's width less the grid's
   padding (2 × 0.5rem) and its two gaps (2 × 0.5rem), over three; a row is 16/9 of
   that. A 1×1 tile is exactly 9:16, and an n-track span (n cells plus the gaps
   between them) lands on the same grid lines as its neighbours. The 0.5rem is
   `gap-2 p-2` on the grid and BOARD_GAP_PX in the script. */
.board-grid {
  grid-auto-rows: calc((100cqw - 2rem) / 3 * 16 / 9);
}

/* The card, its glass and the blurred backdrop are the shared phone card (main.css →
   "Phone cards"). Its rim is a box-shadow there, so ring utilities can't draw over
   it: the rim states live here. No hover motion — the rim and shadow deepen. */
.board-tile {
  box-shadow: 0 0 0 1px var(--ui-border);
}

.board-tile:hover {
  box-shadow:
    0 0 0 1px var(--ui-border-accented),
    0 10px 24px -12px rgb(0 0 0 / 0.45);
}

.board-tile.tile-resizing,
.board-tile.tile-resizing:hover {
  z-index: 10;
  box-shadow:
    0 0 0 2px var(--ui-primary),
    0 10px 24px -12px color-mix(in oklch, var(--ui-primary) 45%, transparent);
}

/* Keyboard focus on a pinned post: drawn inside the card, over its picture. */
.board-post:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}

.tile-settle {
  animation: board-tile-settle 420ms cubic-bezier(0.2, 1.7, 0.36, 1);
}

@keyframes board-tile-settle {
  0% {
    transform: scale(1);
  }
  40% {
    transform: scale(1.02);
  }
  100% {
    transform: scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .tile-settle {
    animation: none;
  }
}
</style>
