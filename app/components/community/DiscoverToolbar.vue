<script setup lang="ts">
// The feed's control row. Every control says what it is — no bare icons, no
// truncated value:
//
//   [ Everyone | Friends | Following ]   [ Mosaic | Reels ]  #filters  [ Phone | Desktop ]
//    scope (signed-in)                     view               host slot  tile shape
//
// The row wraps: in a narrow side panel the scope takes the first line and the view
// controls the second; on a wide sheet it is one line. The scope row is a fill
// control, so when even three names do not fit it keeps the selected one and moves
// the rest into its labelled More menu (UiSegmentedControl).
//
// What the feed is narrowed TO (a hashtag, a category picked in Search) is the filter
// rail under this row. A host adds controls through the `filters` slot (the community
// panel puts the Only widgets switch there).
//
// Writing a post is NOT here: the host has one Create action (the panel's header).
// A host with no such action (the public page) asks for the button with `compose`.
import type { FeedScope, FeedView } from '~/composables/community/useCommunityFeed'
import { SHAPE_CHOICE_MIN_PX, type PostShape } from '~/composables/community/useCommunityPostShape'

withDefaults(defineProps<{
  view: FeedView
  scope: FeedScope
  /** Scope + compose need an account. */
  authed?: boolean
  /** Hide the view switcher (a host that is always one view). */
  hideViews?: boolean
  /** Show the New post button (a host without a Create action of its own). */
  compose?: boolean
  /** Show the tile shape (phone / desktop) with the view controls. */
  showShape?: boolean
}>(), {
  authed: false,
  hideViews: false,
  compose: false,
  showShape: false
})

const emit = defineEmits<{
  'update:view': [value: FeedView]
  'update:scope': [value: FeedScope]
  compose: []
}>()

const { t } = useI18n({ useScope: 'global' })

const viewItems = computed(() => [
  { value: 'explore', icon: 'i-lucide-layout-dashboard', label: t('community.filters.mosaic') },
  { value: 'reels', icon: 'i-lucide-smartphone', label: t('community.filters.reels') }
])

const scopeItems = computed(() => [
  { value: 'discover', icon: 'i-lucide-globe', label: t('community.feed.scopeEveryone') },
  { value: 'friends', icon: 'i-lucide-users', label: t('community.tabs.friends') },
  { value: 'following', icon: 'i-lucide-orbit', label: t('community.tabs.following') }
])

// The row's own width: what an unchosen tile shape defaults on, as the grid's does.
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

const { shape, setShape } = useCommunityPostShape(width)
/** Room for the tile shape beside the view controls. A narrow side panel holds two
 *  columns of phone-shaped tiles either way, so the choice is not offered there. */
const roomy = computed(() => width.value >= SHAPE_CHOICE_MIN_PX)
const shapeItems = computed(() => [
  { value: 'phone', icon: 'i-lucide-smartphone', label: t('community.feed.shape.phone') },
  { value: 'desktop', icon: 'i-lucide-monitor', label: t('community.feed.shape.desktop') }
])
</script>

<template>
  <div ref="root" class="discover-toolbar flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
    <div
      v-if="authed"
      class="min-w-0 shrink-0 rounded-full bg-elevated/60 p-0.5 ring-1 ring-inset ring-default"
      :aria-label="t('community.feed.scopeLabel')"
      data-testid="discover-scope"
    >
      <!-- Sized to its labels rather than stretched: stretched, the three segments
           left uneven holes around short names like "Friends". -->
      <UiSegmentedControl
        pill
        :model-value="scope"
        :items="scopeItems"
        @update:model-value="emit('update:scope', $event as FeedScope)"
      />
    </div>

    <!-- Who (left) and how (right): the view, the widget filter and the tile shape
         gather at the far edge, so the row reads as two groups, not four. -->
    <div v-if="!hideViews || $slots.filters" class="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1.5">
      <div
        v-if="!hideViews"
        class="rounded-full bg-elevated/60 p-0.5 ring-1 ring-inset ring-default"
        :aria-label="t('community.filters.views')"
        data-testid="discover-views"
      >
        <UiSegmentedControl
          pill
          :model-value="view"
          :items="viewItems"
          @update:model-value="emit('update:view', $event as FeedView)"
        />
      </div>

      <slot name="filters" :compact="false" />

      <div
        v-if="showShape && roomy && !hideViews && view === 'explore'"
        class="rounded-full bg-elevated/60 p-0.5 ring-1 ring-inset ring-default"
        :aria-label="t('community.feed.shape.label')"
        data-testid="discover-shape"
      >
        <UiSegmentedControl
          pill
          :model-value="shape"
          :items="shapeItems"
          @update:model-value="setShape($event as PostShape)"
        />
      </div>
    </div>

    <slot name="trailing" />

    <UButton
      v-if="authed && compose"
      icon="i-lucide-pen-line"
      :label="t('community.toolbar.newPost')"
      color="primary"
      variant="soft"
      size="sm"
      class="ml-auto shrink-0 rounded-full"
      data-testid="discover-new-post"
      @click="emit('compose')"
    />
  </div>
</template>
