<script setup lang="ts">
// One moodboard rendered as the span grid (the Explore mosaic grammar): media
// covers, live sandboxed widgets, and pinned community posts hydrated live so
// they never go stale. Owner mode adds the add/upload/manage chrome; viewer
// mode is otherwise read-only and powers the public profile page.
//
// Tiles resize on BOTH sides, but only the owner's layout is real: an owner's
// resize persists to the item rows and is what every visitor lands on, while a
// visitor's resize is a local rearrangement held in memory for this visit only.
// Nothing a visitor does is written anywhere, so the board always comes back to
// the profile's own layout — "Reset layout" gets there without a reload.
import { notify } from '~/utils/notify'
import { buildBoardScreen, MAX_BOARD_SCREEN_WIDGETS } from '~/community/boardWidgets'
import { publicPostPath } from '~/utils/community/postUrl'
import { clampAxis, type TileSpan } from '~/utils/community/tileSpan'
import type { HydratedPinnedPost, ProfileBoard, ProfileBoardItem } from '~/types/boards'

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

function pinnedPost(item: ProfileBoardItem): HydratedPinnedPost | null {
  return item.post_id ? hydrated.value.get(item.post_id) ?? null : null
}

function pinnedAuthor(post: HydratedPinnedPost): string {
  return post.author_display_name || post.author_username || t('community.post.unnamed')
}

function pinnedCover(post: HydratedPinnedPost) {
  return post.media[0] ?? null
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
  tileSelector: '[data-board-tile]'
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

    <div class="board-scroller min-h-0 flex-1 overflow-y-auto" @scroll="emit('scroll', $event)">
      <div
        v-if="!items.length"
        class="flex h-full flex-col items-center justify-center gap-2 p-8 text-center"
      >
        <UIcon name="i-lucide-layout-dashboard" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ owner ? t('community.boards.emptyOwner') : t('community.boards.emptyViewer') }}</p>
      </div>

      <div v-else class="board-grid grid grid-cols-3 gap-0.5 p-0.5 [grid-auto-flow:dense]">
        <div
          v-for="item in items"
          :key="item.id"
          data-board-tile
          class="group relative overflow-hidden rounded-sm bg-elevated/40"
          :class="tileClass(item)"
        >
          <!-- Media -->
          <template v-if="item.kind === 'image'">
            <img
              :src="item.url ?? undefined"
              :alt="board.title"
              class="h-full w-full object-cover"
              loading="lazy"
            >
          </template>
          <template v-else-if="item.kind === 'video'">
            <video
              :src="item.url ?? undefined"
              class="h-full w-full bg-black object-cover"
              controls
              muted
              playsinline
              preload="metadata"
            />
          </template>

          <!-- Live widget -->
          <CommunityWidgetPreview
            v-else-if="item.kind === 'widget' && item.artifact"
            :post-id="`board:${item.id}`"
            :artifact="item.artifact"
            compact
            class="h-full w-full"
          />

          <!-- Saved link (shared in from TikTok/Instagram/YouTube/anywhere).
               Plays in place where the provider offers an embed; always able to
               open the original. Never a copy of the media. -->
          <CommunityLinkTile v-else-if="item.kind === 'link'" :item="item" />

          <!-- Pinned post -->
          <template v-else-if="item.kind === 'post'">
            <button
              v-if="pinnedPost(item)"
              type="button"
              class="flex h-full w-full flex-col text-left"
              @click="openPinnedPost(pinnedPost(item)!)"
            >
              <template v-if="pinnedCover(pinnedPost(item)!)">
                <img
                  v-if="pinnedCover(pinnedPost(item)!)!.media_type === 'image'"
                  :src="pinnedCover(pinnedPost(item)!)!.url"
                  :alt="pinnedAuthor(pinnedPost(item)!)"
                  class="min-h-0 w-full flex-1 object-cover"
                  loading="lazy"
                >
                <video
                  v-else
                  :src="pinnedCover(pinnedPost(item)!)!.url"
                  class="min-h-0 w-full flex-1 bg-black object-cover"
                  muted
                  playsinline
                  preload="metadata"
                />
              </template>
              <p
                v-else
                class="min-h-0 flex-1 overflow-hidden bg-gradient-to-br from-primary/12 via-elevated/50 to-elevated/80 p-3 text-[13px] font-medium leading-5 text-highlighted"
              >{{ pinnedPost(item)!.body }}</p>
              <span class="flex shrink-0 items-center gap-1.5 bg-default/85 px-2 py-1.5">
                <UAvatar :src="pinnedPost(item)!.author_avatar_url ?? undefined" :alt="pinnedAuthor(pinnedPost(item)!)" size="3xs" />
                <span class="min-w-0 flex-1 truncate text-[10px] font-medium text-muted">{{ pinnedAuthor(pinnedPost(item)!) }}</span>
                <span class="flex shrink-0 items-center gap-0.5 text-[10px] tabular-nums text-dimmed">
                  <UIcon name="i-lucide-heart" class="size-3" />
                  {{ pinnedPost(item)!.like_count }}
                </span>
              </span>
            </button>
            <div v-else class="flex h-full w-full flex-col items-center justify-center gap-1 p-3 text-center">
              <UIcon name="i-lucide-bookmark-x" class="size-5 text-dimmed" />
              <p class="text-[11px] text-dimmed">{{ t('community.boards.pinGone') }}</p>
            </div>
          </template>

          <!-- Owner tile chrome -->
          <UButton
            v-if="owner"
            icon="i-lucide-x"
            size="3xs"
            color="neutral"
            variant="solid"
            square
            class="absolute right-1 top-1 z-10 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
            :aria-label="t('community.boards.removeItem')"
            @click="removeItem(item)"
          />
          <!-- Sizing grip: drag between 1×1 and 3×3, tap to cycle small →
               medium → large, arrow keys to nudge one axis. Visitors get it
               too — their layout just never leaves this tab. -->
          <CommunityTileResizeGrip
            class="absolute bottom-1 right-1 z-10 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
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

/* Same track math as the Explore mosaic: one row = one column inside 2px
   padding + 2 × 2px gaps, so spans stay aligned and 1×1 tiles stay square. */
.board-grid {
  grid-auto-rows: calc((100cqw - 0.5rem) / 3);
}

.tile-resizing {
  z-index: 10;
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
