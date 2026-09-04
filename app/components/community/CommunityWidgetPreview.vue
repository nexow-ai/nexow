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
   * This post is the VIEWER'S OWN and carries no thumbnail: once the preview has
   * rendered, photograph it and hand the picture to the server so every later
   * reader gets a static tile instead of a live sandbox. Hosts pass the post's
   * author id; the server checks ownership again from the JWT.
   */
  backfillPostId?: string | null
}>(), {
  compact: false,
  eager: false,
  paused: false,
  backfillPostId: null
})

const { t } = useI18n({ useScope: 'global' })

const active = computed(() => resolveActiveWidgetVersion(props.artifact))
const code = computed(() => active.value?.code.trim() || null)
// The tree, for the mount: a published multi-file widget previewed from its entry
// alone fails on its first relative import.
const files = computed(() => (active.value ? versionFiles(active.value) : []))
const widgetId = computed(() => `community:${props.postId}`)
// Published demo candles (validated — the payload is reader-controlled data):
// replayed by the bridge when the viewer lacks the author's connectors.
const demoData = computed(() => parseWidgetDemoData(props.artifact.demo))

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
  if (visible.value && !holdsSlot) {
    if (budget.tryAcquire()) {
      holdsSlot = true
      live.value = true
    }
  } else if (!visible.value && holdsSlot) {
    budget.release()
    holdsSlot = false
    live.value = false
  }
}

watch([visible, budget.activeCount, budget.detailHeld], syncSlot)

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
      :paused="!visible || paused"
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
    <img
      v-else-if="artifact.thumbnail"
      :src="artifact.thumbnail"
      :alt="artifact.title"
      class="h-full w-full object-cover"
      loading="lazy"
    >
    <div
      v-else
      class="flex h-full flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-primary/12 via-elevated/50 to-elevated/80 px-4 text-center"
      :class="compact ? '' : 'min-h-[200px]'"
    >
      <UIcon name="i-lucide-box" class="size-5 text-primary/60" />
      <p class="truncate text-xs font-medium text-muted">{{ artifact.title }}</p>
    </div>
  </div>
</template>
