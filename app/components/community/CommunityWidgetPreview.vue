<script setup lang="ts">
// Live, interactive preview of a shared widget post. Runs the published version
// inside the same sandboxed iframe runtime as the dashboard — code never appears
// in the DOM outside the opaque-origin iframe. Mount is deferred until the post
// scrolls near the viewport, and GATED by the global live-preview budget: those
// sandboxes share the host page's main thread, so a feed that boots one per
// tile freezes the whole app (see useLivePreviewBudget). Tiles that can't get a
// slot render the captured thumbnail, or a static placeholder, instead — and a
// tile that scrolls away releases its slot so the budget rotates with the
// viewport.
import { resolveActiveWidgetVersion } from '~/utils/community/widgetArtifact'
import { versionFiles } from '~/widgets/files'
import { useLivePreviewBudget } from '~/composables/community/useLivePreviewBudget'
import { parseWidgetDemoData } from '~/widgets/demoData'
import { useThumbnailBackfill } from '~/composables/community/useThumbnailBackfill'
import type { WidgetArtifact } from '~/types/profileFeed'
import { textTileBackground } from '~/utils/community/postVisual'
import { publishedDocsTree } from '~/widgets/docsPublic'

const props = withDefaults(defineProps<{
  postId: string
  artifact: WidgetArtifact
  /** Drop the 200px floor so the host can render a short preview strip. */
  compact?: boolean
  /**
   * Boot the sandbox immediately — skip the IntersectionObserver gate AND the
   * live-preview budget. Use in modals / detail pages where the preview is the
   * reason the surface opened; feed tiles keep the default deferred, budgeted
   * mount so a mosaic doesn't spin up every iframe at once.
   *
   * Eager surfaces also take a DETAIL HOLD: every feed tile releases its slot
   * for the duration, so a listing's game loop isn't stacked on top of the
   * catalogue mosaics that opened it.
   */
  eager?: boolean
  /**
   * Host wants the sandbox parked (minimized preview, etc.). Same pause path
   * the off-screen feed tiles use — rAF loops freeze instead of burning the
   * main thread behind a shrunk frame.
   */
  paused?: boolean
  /**
   * Mount the sandbox before the tile is seen — the vertical feed's next slide — so
   * the swipe lands on a widget already booted. It claims a budget slot like a
   * visible tile but stays paused until it really is on screen.
   */
  preload?: boolean
  /**
   * With `preload`: let the not-yet-seen widget load its data now (fetches,
   * subscriptions), held — no animation, no sound — instead of paused, so it lands
   * already filled in. The host decides (connection allowing, see canPrefetchAhead).
   */
  preloadData?: boolean
  /**
   * The host knows this tile is behind the reader (the vertical feed's slide just
   * swiped past): give the sandbox and its budget slot back even though the observer
   * may still count it as intersecting — a full-screen reel left exactly at the edge
   * of the screen does, for as long as nobody scrolls.
   */
  release?: boolean
  /**
   * This post is the VIEWER'S OWN and carries no thumbnail: once the preview has
   * rendered, photograph it and hand the picture to the server so every later
   * reader gets a static tile instead of a live sandbox. Hosts pass the post's
   * author id; the server checks ownership again from the JWT.
   */
  backfillPostId?: string | null
  /** Offer the small Widget ⇄ Docs switch when the widget has docs. */
  docsToggle?: boolean
  /**
   * While not live, fit the captured picture over a blurred copy of itself (the
   * phone card's rule for a picture that is not ours to crop) instead of cropping
   * it to the frame. A moodboard's 9:16 tiles ask for it.
   */
  fitPicture?: boolean
}>(), {
  compact: false,
  eager: false,
  paused: false,
  preload: false,
  preloadData: false,
  release: false,
  backfillPostId: null,
  docsToggle: true,
  fitPicture: false
})

const { t } = useI18n({ useScope: 'global' })

// The waiting cover (no live slot, no captured picture): the widget's own icon on a
// colour of its own, like an app on a home screen — a mosaic of these reads as a
// shelf of apps, not a wall of grey boxes. The icon's background tints the colour.
const coverIcon = computed(() => props.artifact.icon?.url ?? null)
const coverBackground = computed(() => textTileBackground(props.postId, props.artifact.icon?.background ?? null))

const active = computed(() => resolveActiveWidgetVersion(props.artifact))
const code = computed(() => active.value?.code.trim() || null)
// The tree, for the mount: a published multi-file widget previewed from its entry
// alone fails on its first relative import.
const files = computed(() => (active.value ? versionFiles(active.value) : []))
const widgetId = computed(() => `community:${props.postId}`)
// Published demo candles (validated — the payload is reader-controlled data):
// replayed by the bridge when the viewer lacks the author's connectors.
const demoData = computed(() => parseWidgetDemoData(props.artifact.demo))

// The widget's docs, one tap away on any surface that shows it (feed, post, listing). The
// sandbox stays mounted underneath — parked, not torn down — so switching back is instant.
const docsTree = computed(() => (props.docsToggle ? publishedDocsTree(props.artifact) : null))
const showDocs = ref(false)

const root = useTemplateRef<HTMLElement>('root')
const visible = ref(false)
/** Holds a budget slot (or is eager) — the sandbox runtime is mounted. */
const live = ref(false)
/** True once this instance claimed a slot it must hand back. */
let holdsSlot = false
/** True once this eager instance claimed the detail hold. */
let holdsDetail = false
let observer: IntersectionObserver | null = null

const budget = useLivePreviewBudget()

/** Mounted ahead of being seen: the frame is HELD (no animation, no sound, nothing that
 *  scrolls the page) until the tile really is on screen... */
const ahead = computed(() => !visible.value && props.preload)
/** ...and, when the host allows it, its data is live meanwhile instead of paused. */
const prefetching = computed(() => ahead.value && props.preloadData)

// Claim/release the budget slot as the tile enters/leaves the viewport. Also
// re-runs when another preview releases its slot (activeCount drops), or when
// an eager detail surface opens/closes (detailHeld), so feed mosaics park for
// a listing page and wake back up when it closes.
function syncSlot() {
  if (props.eager) return
  // A detail surface owns the main thread — drop the feed sandbox even if this
  // tile is still geometrically intersecting under the overlay.
  if (budget.detailHeld.value) {
    if (holdsSlot) {
      budget.release()
      holdsSlot = false
      live.value = false
    }
    return
  }
  const wanted = (visible.value && !props.release) || props.preload
  if (wanted && !holdsSlot) {
    if (budget.tryAcquire()) {
      holdsSlot = true
      live.value = true
    }
  } else if (!wanted && holdsSlot) {
    budget.release()
    holdsSlot = false
    live.value = false
  }
}

watch([visible, () => props.preload, () => props.release, budget.activeCount, budget.detailHeld], syncSlot)

// Going live is the only moment a picture can be taken. Gated on the host having
// asked (their post, no thumbnail yet) — useThumbnailBackfill itself is one-shot
// per post, so a tile scrolling in and out doesn't re-photograph.
const { backfill } = useThumbnailBackfill()
watch(live, (isLive) => {
  if (!isLive || !props.backfillPostId || props.artifact.thumbnail) return
  backfill(props.backfillPostId, widgetId.value)
})

onMounted(() => {
  // Modals and listing pages ask for the widget up front. Waiting on intersection
  // left those surfaces stuck on a spinner whenever the observer never fired
  // (teleported overlays, zero-height flex stages before layout, etc.).
  if (props.eager || !root.value || typeof IntersectionObserver === 'undefined') {
    visible.value = true
    if (props.eager) {
      budget.holdDetail()
      holdsDetail = true
      live.value = true
    } else {
      syncSlot()
    }
    return
  }
  observer = new IntersectionObserver(
    (entries) => {
      visible.value = entries.some((e) => e.isIntersecting)
    },
    { rootMargin: '160px' }
  )
  observer.observe(root.value)
  // A tile mounted ahead (`preload` already true) claims its slot now: the watcher
  // only sees later changes, so the slide below the first one used to wait for it.
  if (props.preload) syncSlot()
})

onBeforeUnmount(() => {
  observer?.disconnect()
  if (holdsSlot) {
    budget.release()
    holdsSlot = false
  }
  if (holdsDetail) {
    budget.releaseDetail()
    holdsDetail = false
  }
})
</script>

<template>
  <div
    ref="root"
    class="relative h-full w-full overflow-hidden bg-default"
    :class="compact ? '' : 'min-h-[200px]'"
    :aria-label="artifact.title"
  >
    <WidgetsRuntime
      v-if="live && code"
      :code="code"
      :files="files"
      :widget-id="widgetId"
      :paused="(!visible && !prefetching) || paused || showDocs"
      :held="ahead"
      :embeds-inert="!eager"
      :demo-data="demoData"
      stats="off"
      :lineage-id="artifact.lineage?.id ?? null"
      :poster="artifact.thumbnail ?? null"
      :title="artifact.title"
    />
    <div
      v-else-if="!code"
      class="flex h-full flex-col items-center justify-center gap-1.5 px-4 text-center text-dimmed"
      :class="compact ? '' : 'min-h-[200px]'"
    >
      <UIcon name="i-lucide-triangle-alert" class="size-5" />
      <p class="text-xs">{{ t('community.artifact.previewUnavailable') }}</p>
    </div>
    <!-- No slot free (or not yet on screen): the captured thumbnail is the next
         best truthful picture; failing that, a quiet static placeholder. Both
         cost nothing, unlike a stalled white sandbox. -->
    <template v-else-if="artifact.thumbnail">
      <img
        v-if="fitPicture"
        :src="artifact.thumbnail"
        alt=""
        aria-hidden="true"
        class="phone-backdrop absolute inset-0 h-full w-full object-cover"
        loading="lazy"
      >
      <img
        :src="artifact.thumbnail"
        :alt="artifact.title"
        class="h-full w-full"
        :class="fitPicture ? 'relative object-contain' : 'object-cover'"
        loading="lazy"
      >
    </template>
    <div
      v-else
      class="widget-cover relative flex h-full flex-col items-center justify-center gap-2.5 overflow-hidden px-4 text-center text-white"
      :class="compact ? '' : 'min-h-[200px]'"
      :style="{ background: coverBackground }"
    >
      <span class="widget-cover__light" aria-hidden="true" />
      <img
        v-if="coverIcon"
        :src="coverIcon"
        alt=""
        class="relative rounded-[22%] object-cover shadow-xl ring-1 ring-white/30"
        :class="compact ? 'size-12' : 'size-16'"
        loading="lazy"
      >
      <span
        v-else
        class="relative flex items-center justify-center rounded-[22%] bg-white/20 shadow-xl ring-1 ring-white/35 backdrop-blur-sm"
        :class="compact ? 'size-12' : 'size-16'"
      >
        <UIcon name="i-lucide-box" :class="compact ? 'size-6' : 'size-8'" />
      </span>
      <!-- Mosaic tiles caption the title themselves. -->
      <p v-if="!compact" class="relative line-clamp-2 max-w-[80%] text-sm font-semibold drop-shadow">{{ artifact.title }}</p>
    </div>

    <div
      v-if="showDocs && docsTree"
      class="absolute inset-0 z-[5] overflow-y-auto bg-default p-2 text-left"
      data-testid="widget-docs-pane"
      @click.stop
      @pointerdown.stop
    >
      <WidgetsDocsViewer :files="docsTree" />
    </div>
    <UTooltip v-if="docsTree" :text="showDocs ? t('community.artifact.showWidget') : t('community.artifact.showDocs')">
      <UButton
        :icon="showDocs ? 'i-lucide-app-window' : 'i-lucide-book-open'"
        color="neutral"
        variant="soft"
        size="xs"
        square
        class="absolute bottom-2 left-2 z-10 shadow-sm"
        :aria-label="showDocs ? t('community.artifact.showWidget') : t('community.artifact.showDocs')"
        :aria-pressed="showDocs"
        data-testid="widget-docs-toggle"
        @pointerdown.stop
        @click.stop="showDocs = !showDocs"
      />
    </UTooltip>
  </div>
</template>

<style scoped>
/* Two soft highlights and a floor shade, so the flat gradient reads as a lit surface. */
.widget-cover__light {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(70% 55% at 22% 12%, rgb(255 255 255 / 0.28), transparent 70%),
    radial-gradient(60% 50% at 88% 100%, rgb(0 0 0 / 0.22), transparent 70%);
  pointer-events: none;
}
</style>
