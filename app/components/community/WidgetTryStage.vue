<script setup lang="ts">
// "Try it": a shared widget, run the way it would run on your own canvas.
//
// A widget in a post used to sit inside the post's frame — a small 9:16 phone in
// the middle of an Instagram-style card, with the comments taking a third of the
// width and the comment field often below the fold. To decide whether to add a
// widget you have to USE it, so this stage gives it the whole window:
//
//   top bar   what it is and who made it, then the host's actions (Add to my
//             screen, Save…), Details / comments toggles, Phone / Desktop,
//             full screen and close
//   stage     the live widget, edge to edge (or framed as a phone, to check
//             how it holds up narrow)
//   drawer    on demand, from the right: the host's details (the post card,
//             the listing's description) and the comments, whose field stays
//             pinned at the bottom
//
// It is sized from the fixed overlay (inset), never from viewport units: the UI
// zoom is CSS `zoom` on <html>, under which 100dvh overshoots the screen — the
// very bug that hid the comment field.
//
// Hosts: CommunityPostAssetModal (a widget post) and MarketplaceAssetPage (a
// widget listing). The install path stays theirs — they pass their buttons in.
import type { WidgetArtifact } from '~/types/profileFeed'

type DrawerTab = 'details' | 'comments'

const open = defineModel<boolean>('open', { default: false })

const props = withDefaults(defineProps<{
  title: string
  artifact: WidgetArtifact | null
  /** Sandbox key for the preview (a post id, or `<assetId>:try`). */
  previewId: string
  authorName?: string | null
  authorAvatar?: string | null
  /** The backing post: its comments live in the drawer. */
  postId?: string | null
  commentCount?: number | null
  /** No code was sent (unpaid listing): the host's `locked` slot fills the stage. */
  locked?: boolean
  /** Open on a drawer tab (arriving from a comment, say). */
  initialTab?: DrawerTab | null
  /** Whether Escape / the backdrop may close it (a nested dialog may be up). */
  dismissible?: boolean
}>(), {
  authorName: null,
  authorAvatar: null,
  postId: null,
  commentCount: null,
  locked: false,
  initialTab: null,
  dismissible: true
})

const slots = defineSlots<{
  actions?: () => unknown
  details?: () => unknown
  locked?: () => unknown
}>()

const { t } = useI18n({ useScope: 'global' })

const hasDetails = computed(() => !!slots.details)
const hasComments = computed(() => !!props.postId)

const drawerOpen = ref(false)
const tab = ref<DrawerTab>('details')
// The thread loads the first time it is shown, then stays mounted (scroll, draft).
const commentsSeen = ref(false)
watch([drawerOpen, tab], ([isOpen, current]) => {
  if (isOpen && current === 'comments') commentsSeen.value = true
})

function openDrawer(next: DrawerTab) {
  if (drawerOpen.value && tab.value === next) {
    drawerOpen.value = false
    return
  }
  tab.value = next
  drawerOpen.value = true
}

watch(open, (isOpen) => {
  if (!isOpen) return
  if (props.initialTab === 'comments' && hasComments.value) {
    tab.value = 'comments'
    drawerOpen.value = true
  } else if (props.initialTab === 'details' && hasDetails.value) {
    tab.value = 'details'
    drawerOpen.value = true
  } else {
    tab.value = hasDetails.value ? 'details' : 'comments'
    drawerOpen.value = false
  }
}, { immediate: true })

const tabItems = computed(() => [
  ...(hasDetails.value ? [{ value: 'details', label: t('community.postPage.details'), icon: 'i-lucide-info' }] : []),
  ...(hasComments.value
    ? [{
        value: 'comments',
        label: props.commentCount ? `${t('community.comments.title')} · ${props.commentCount}` : t('community.comments.title'),
        icon: 'i-lucide-message-circle'
      }]
    : [])
])

defineExpose({ openDrawer })

// ---- Phone / desktop frame ---------------------------------------------------
type Frame = 'desktop' | 'phone'
const frame = ref<Frame>('desktop')
const frameItems = computed(() => [
  { value: 'desktop', icon: 'i-lucide-monitor', label: t('community.feed.shape.desktop') },
  { value: 'phone', icon: 'i-lucide-smartphone', label: t('community.feed.shape.phone') }
])

// ---- Full screen ----------------------------------------------------------------
const stage = ref<HTMLElement | null>(null)
const isFullscreen = ref(false)
const canFullscreen = import.meta.client && typeof document !== 'undefined' && !!document.fullscreenEnabled

function syncFullscreen() {
  isFullscreen.value = !!document.fullscreenElement && document.fullscreenElement === stage.value
}

async function toggleFullscreen() {
  if (!canFullscreen) return
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await stage.value?.requestFullscreen()
  } catch {
    // Refused (iframe policy, user gesture lost): the stage is already big.
  }
}

// ---- Closing ----------------------------------------------------------------------
function close() {
  if (!props.dismissible) return
  open.value = false
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !open.value) return
  // Full screen eats its own Escape; with the drawer open, Escape folds it first.
  if (document.fullscreenElement) return
  e.stopPropagation()
  if (drawerOpen.value) drawerOpen.value = false
  else close()
}

watch(open, (isOpen) => {
  if (!import.meta.client) return
  if (isOpen) {
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('fullscreenchange', syncFullscreen)
  } else {
    window.removeEventListener('keydown', onKey, true)
    document.removeEventListener('fullscreenchange', syncFullscreen)
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
  }
}, { immediate: true })

onBeforeUnmount(() => {
  if (!import.meta.client) return
  window.removeEventListener('keydown', onKey, true)
  document.removeEventListener('fullscreenchange', syncFullscreen)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-[115] flex bg-black/60 p-2 backdrop-blur-sm sm:p-4"
      data-testid="widget-try-stage"
      @click.self="close"
    >
      <div
        class="flex min-h-0 w-full flex-col overflow-hidden rounded-2xl border border-default bg-default shadow-2xl"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
      >
        <!-- ---- Top bar ------------------------------------------------------ -->
        <header class="flex shrink-0 items-center gap-2 border-b border-default px-3 py-2">
          <UAvatar
            v-if="authorName"
            :src="authorAvatar ?? undefined"
            :alt="authorName"
            size="sm"
            class="shrink-0"
          />
          <span v-else class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
            <UIcon name="i-lucide-box" class="size-4 text-primary" />
          </span>
          <div class="min-w-0 flex-1">
            <h2 class="truncate text-sm font-semibold leading-5 text-highlighted">{{ title }}</h2>
            <p v-if="authorName" class="truncate text-xs leading-4 text-muted">
              {{ t('community.postPage.byAuthor', { name: authorName }) }}
            </p>
          </div>

          <div class="flex shrink-0 items-center gap-1">
            <slot name="actions" />

            <span class="mx-1 hidden h-5 w-px bg-(--ui-border) sm:block" aria-hidden="true" />

            <div
              v-if="!locked"
              class="hidden rounded-full bg-elevated/60 p-0.5 ring-1 ring-inset ring-default md:block"
              data-testid="try-stage-frame"
            >
              <div class="flex">
                <UTooltip v-for="f in frameItems" :key="f.value" :text="f.label">
                  <button
                    type="button"
                    class="flex size-7 items-center justify-center rounded-full transition-colors"
                    :class="frame === f.value ? 'bg-default text-highlighted shadow-xs ring-1 ring-default' : 'text-muted hover:text-highlighted'"
                    :aria-label="f.label"
                    :aria-pressed="frame === f.value"
                    @click="frame = f.value as Frame"
                  >
                    <UIcon :name="f.icon" class="size-4" />
                  </button>
                </UTooltip>
              </div>
            </div>

            <UTooltip v-if="hasDetails" :text="drawerOpen && tab === 'details' ? t('community.postPage.hideDetails') : t('community.postPage.showDetails')">
              <UButton
                icon="i-lucide-info"
                color="neutral"
                :variant="drawerOpen && tab === 'details' ? 'soft' : 'ghost'"
                size="sm"
                square
                :aria-label="t('community.postPage.details')"
                :aria-pressed="drawerOpen && tab === 'details'"
                data-testid="try-stage-details"
                @click="openDrawer('details')"
              />
            </UTooltip>
            <UTooltip v-if="hasComments" :text="t('community.comments.title')">
              <UButton
                icon="i-lucide-message-circle"
                color="neutral"
                :variant="drawerOpen && tab === 'comments' ? 'soft' : 'ghost'"
                size="sm"
                :label="commentCount ? String(commentCount) : undefined"
                :square="!commentCount"
                :aria-label="t('community.comments.title')"
                :aria-pressed="drawerOpen && tab === 'comments'"
                data-testid="try-stage-comments"
                @click="openDrawer('comments')"
              />
            </UTooltip>
            <UTooltip
              v-if="canFullscreen && !locked"
              :text="isFullscreen ? t('community.postPage.exitFullscreen') : t('community.postPage.fullscreen')"
            >
              <UButton
                :icon="isFullscreen ? 'i-lucide-minimize' : 'i-lucide-maximize'"
                color="neutral"
                variant="ghost"
                size="sm"
                square
                class="hidden sm:inline-flex"
                :aria-label="isFullscreen ? t('community.postPage.exitFullscreen') : t('community.postPage.fullscreen')"
                data-testid="try-stage-fullscreen"
                @click="toggleFullscreen"
              />
            </UTooltip>
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="sm"
              square
              :aria-label="t('common.close')"
              data-testid="try-stage-close"
              @click="close"
            />
          </div>
        </header>

        <div class="relative flex min-h-0 flex-1">
          <!-- ---- Stage ------------------------------------------------------- -->
          <section
            ref="stage"
            class="try-stage relative min-h-0 min-w-0 flex-1 overflow-hidden bg-default"
            :class="frame === 'phone' && !locked ? 'try-stage--phone' : ''"
          >
            <div v-if="locked" class="absolute inset-0">
              <slot name="locked" />
            </div>
            <div
              v-else-if="artifact"
              class="absolute inset-0 flex items-center justify-center"
              :class="frame === 'phone' ? 'p-4' : ''"
            >
              <div
                class="overflow-hidden bg-default"
                :class="frame === 'phone'
                  ? 'aspect-[9/16] h-full max-w-full rounded-[1.75rem] shadow-2xl ring-1 ring-default'
                  : 'size-full'"
              >
                <CommunityWidgetPreview
                  :post-id="previewId"
                  :artifact="artifact"
                  eager
                  compact
                  class="size-full"
                />
              </div>
            </div>
          </section>

          <!-- ---- Drawer ------------------------------------------------------
               Mounted the whole time (v-show): the details slot can hold the card
               whose install path the top bar's buttons call into. -->
          <aside
            v-show="drawerOpen"
            class="flex min-h-0 flex-col border-l border-default bg-default max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-10 max-md:w-full max-md:max-w-sm max-md:shadow-2xl md:w-[clamp(320px,28vw,400px)] md:shrink-0"
            data-testid="try-stage-drawer"
            :aria-label="tab === 'comments' ? t('community.comments.title') : t('community.postPage.details')"
          >
            <div class="flex shrink-0 items-center gap-2 border-b border-default px-2 py-1.5">
              <UiSegmentedControl
                v-if="tabItems.length > 1"
                fill
                class="min-w-0 flex-1"
                :model-value="tab"
                :items="tabItems"
                @update:model-value="tab = $event as DrawerTab"
              />
              <p v-else class="min-w-0 flex-1 px-1 text-sm font-semibold text-highlighted">
                {{ tabItems[0]?.label }}
              </p>
              <UButton
                icon="i-lucide-panel-right-close"
                color="neutral"
                variant="ghost"
                size="xs"
                square
                :aria-label="t('community.postPage.hideDetails')"
                @click="drawerOpen = false"
              />
            </div>
            <div v-show="tab === 'details'" class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <slot name="details" />
            </div>
            <!-- The thread scrolls; its composer stays pinned at the bottom. -->
            <CommunityComments
              v-if="postId && commentsSeen"
              v-show="tab === 'comments'"
              :key="postId"
              :post-id="postId"
              layout="rail"
              class="min-h-0 flex-1"
            />
          </aside>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* Framed as a phone, the stage is a quiet surface for the frame to sit on. */
.try-stage--phone {
  background:
    radial-gradient(60% 50% at 50% 0%, color-mix(in oklch, var(--ui-primary) 8%, transparent), transparent 70%),
    var(--ui-bg-elevated);
}

/* Full screen: the stage alone, on the theme's own background. */
.try-stage:fullscreen {
  background: var(--ui-bg);
}
</style>
