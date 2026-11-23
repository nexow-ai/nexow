<script setup lang="ts">
// Live, interactive preview of a shared widget post. Runs the published version
// inside the same sandboxed iframe runtime as the dashboard — code never appears
// in the DOM outside the opaque-origin iframe. Mount is deferred until the post
// scrolls near the viewport, and GATED by the global live-preview budget: those
// sandboxes share the host page's main thread, so a feed that boots one per
// tile freezes the whole app (see useLivePreviewBudget). A tile that scrolls
// away releases its slot so the budget rotates with the viewport.
//
// PICTURE FIRST, THEN LIVE. A card always opens on a picture of the widget (see
// widgetPictures for where it comes from), fitted whole — never cropped — over a
// blurred copy of itself on the theme's ground. When the tile gets a slot, the live
// sandbox boots UNDER that picture, invisible, and only fades in once the runtime
// says the widget has painted and has its first data ('revealed'). Same box, same
// size, both layers absolutely positioned: the swap never moves the layout. With no
// picture anywhere yet, the generated icon cover stands in, and the first live
// render is photographed for next time (useThumbnailBackfill).
import { resolveActiveWidgetVersion } from '~/utils/community/widgetArtifact'
import { versionFiles } from '~/widgets/files'
import { useLivePreviewBudget } from '~/composables/community/useLivePreviewBudget'
import { parseWidgetDemoData } from '~/widgets/demoData'
import { useThumbnailBackfill } from '~/composables/community/useThumbnailBackfill'
import {
  hostedWidgetPictureUrl,
  immediateWidgetPicture,
  markHostedPictureMissing,
  readCachedWidgetPicture,
  widgetPictureKey
} from '~/composables/community/widgetPictures'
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
   * Fit the picture whole over a blurred copy of itself (the rule for a picture
   * that is not ours to crop) — the default, so no card cuts off the useful part of
   * a capture. `false` crops it to the frame instead, for a host that wants a
   * full-bleed texture rather than the widget's content.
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
  fitPicture: true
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

// ---- the card's picture -----------------------------------------------------
const pictureKey = computed(() => widgetPictureKey(props.postId, active.value))
const publicUrl = (() => {
  try {
    const client = useSupabaseClient()
    return (bucket: string, path: string) => client.storage.from(bucket).getPublicUrl(path).data.publicUrl || null
  } catch {
    return () => null
  }
})()
/** A picture this device took of the card on an earlier visit (read async). */
const cachedPicture = ref<string | null>(immediateWidgetPicture(props.artifact, pictureKey.value))
const hostedFailed = ref(false)
const hostedPicture = computed(() => (hostedFailed.value ? null : hostedWidgetPictureUrl(active.value, publicUrl)))
/** What the card shows before it is live: payload thumbnail, the version's hosted
 *  picture, this device's capture — in that order. */
const picture = computed(() => props.artifact.thumbnail || hostedPicture.value || cachedPicture.value || null)

watch(pictureKey, (key) => {
  if (!import.meta.client || !key || props.artifact.thumbnail) return
  void readCachedWidgetPicture(key).then((url) => {
    if (url && key === pictureKey.value) cachedPicture.value = url
  })
}, { immediate: true })

/** A picture that failed to load gives way to the next one in line. Keyed on the
 *  failing element's own src: the backdrop and the picture both report it. */
function onPictureError(event: Event) {
  const src = (event.target as HTMLImageElement | null)?.getAttribute('src')
  if (!src) return
  const hosted = hostedPicture.value
  if (hosted && src === hosted) {
    markHostedPictureMissing(hosted)
    hostedFailed.value = true
  } else if (src === cachedPicture.value) {
    cachedPicture.value = null
  }
}

// ---- the hand-over to the live widget ---------------------------------------
/** The live sandbox has painted (and has its first data): it is what shows now. */
const revealed = ref(false)
/** ...and the picture under it has finished fading out. */
const pictureGone = ref(false)
let goneTimer: ReturnType<typeof setTimeout> | null = null
const HANDOVER_MS = 320

function onRevealed() {
  revealed.value = true
  if (goneTimer) clearTimeout(goneTimer)
  goneTimer = setTimeout(() => { pictureGone.value = true }, HANDOVER_MS)
  rememberPicture()
}

watch(live, (isLive) => {
  if (isLive) return
  // The slot went back: the picture is what the tile shows again.
  if (goneTimer) clearTimeout(goneTimer)
  revealed.value = false
  pictureGone.value = false
})

// The first live render is the moment a picture can be taken, for a card that has
// none anywhere: kept on this device for next time, and repaired on the server when
// the post is the viewer's own (the host passes its author id; the server checks
// ownership again from the JWT). One-shot per post (useThumbnailBackfill).
const { capture } = useThumbnailBackfill()
function rememberPicture() {
  if (props.artifact.thumbnail) return
  const needsLocal = !hostedPicture.value && !cachedPicture.value
  const backfill = !!props.backfillPostId
  if (!needsLocal && !backfill) return
  capture({
    postId: props.backfillPostId || props.postId,
    widgetId: widgetId.value,
    cacheKey: needsLocal ? pictureKey.value : null,
    backfill
  })
}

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
  if (goneTimer) clearTimeout(goneTimer)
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
    class="widget-card relative h-full w-full overflow-hidden"
    :class="compact ? '' : 'min-h-[200px]'"
    :aria-label="artifact.title"
    :data-card-state="!code ? 'unavailable' : revealed ? 'live' : picture ? 'picture' : 'cover'"
  >
    <div
      v-if="!code"
      class="flex h-full flex-col items-center justify-center gap-1.5 px-4 text-center text-dimmed"
      :class="compact ? '' : 'min-h-[200px]'"
    >
      <UIcon name="i-lucide-triangle-alert" class="size-5" />
      <p class="text-xs">{{ t('community.artifact.previewUnavailable') }}</p>
    </div>
    <template v-else>
      <!-- The picture: on screen from the first frame, under the live widget until it
           has painted. It stays in the flow (hidden once the widget is up) so the box
           keeps the size it opened with whatever the host gives it. Fitted whole over a blurred copy of itself, so nothing useful is
           cropped; the veil keeps the letterbox on the theme's ground in both modes. -->
      <div
        v-if="picture"
        class="relative h-full w-full transition-opacity duration-300 ease-out motion-reduce:transition-none"
        :class="[revealed ? 'opacity-0' : 'opacity-100', pictureGone ? 'invisible' : '']"
        data-card-picture
      >
        <template v-if="fitPicture">
          <img
            :src="picture"
            alt=""
            aria-hidden="true"
            class="phone-backdrop absolute inset-0 h-full w-full object-cover"
            decoding="async"
            @error="onPictureError"
          >
          <span class="widget-card__veil absolute inset-0" aria-hidden="true" />
        </template>
        <img
          :src="picture"
          :alt="artifact.title"
          class="relative h-full w-full"
          :class="fitPicture ? 'object-contain' : 'object-cover'"
          decoding="async"
          loading="lazy"
          @error="onPictureError"
        >
      </div>
      <!-- No picture anywhere yet: the widget's own icon on a colour of its own, like an
           app on a home screen — a mosaic of these reads as a shelf of apps, not a wall
           of grey boxes. -->
      <div
        v-else
        class="widget-cover relative flex h-full flex-col items-center justify-center gap-2.5 overflow-hidden px-4 text-center text-white transition-opacity duration-300 ease-out motion-reduce:transition-none"
        :class="[compact ? '' : 'min-h-[200px]', revealed ? 'opacity-0' : 'opacity-100', pictureGone ? 'invisible' : '']"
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
      <!-- The live widget, booting invisibly in the same box until it has painted. The
           layer is its own wrapper: the runtime's root is `relative`, which would beat
           an `absolute` passed down to it and drop the widget below the box. -->
      <div
        v-if="live"
        class="absolute inset-0 transition-opacity duration-300 ease-out motion-reduce:transition-none"
        :class="revealed ? 'opacity-100' : 'opacity-0'"
        data-card-live
      >
        <WidgetsRuntime
          :code="code"
          :files="files"
          :widget-id="widgetId"
          :paused="(!visible && !prefetching) || paused || showDocs"
          :held="ahead"
          :embeds-inert="!eager"
          :demo-data="demoData"
          stats="off"
          :lineage-id="artifact.lineage?.id ?? null"
          :poster="picture"
          :title="artifact.title"
          @revealed="onRevealed"
        />
      </div>
    </template>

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
/* The card's own ground, so a fitted picture's letterbox (and a widget with a
   transparent page) sits on the theme rather than on whatever is behind the card. */
.widget-card {
  background: var(--ui-bg-elevated);
}

/* Over the blurred backdrop: pulls it toward the theme's background, a little in light
   mode and more in dark, so a capture with a white page does not glare in a dark feed. */
.widget-card__veil {
  background: color-mix(in oklch, var(--ui-bg) 22%, transparent);
}

/* Plain descendant form on purpose: wrapping .dark in the scoped-CSS global helper
   compiles to a bare `.dark` rule that tints the whole app (scopedGlobalSelector.test). */
.dark .widget-card__veil {
  background: color-mix(in oklch, var(--ui-bg) 45%, transparent);
}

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
