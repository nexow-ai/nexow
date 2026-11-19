<script setup lang="ts">
// Asset-first post modal — Explore desktop click + inbox/activity popups for
// posts that are NOT marketplace listings (text/media/link, or legacy widget
// shares without an assetId). Listing-backed posts open MarketplaceAssetPage
// instead so community and catalogue share one shell.
//
// Chrome matches MarketplaceAssetPage: Teleport overlay, max-w-4xl card,
// title bar with copy + close. The focus PostCard fills the body, and the post's
// comments get a column of their own (CommunityPostCommentsRail): on a wide
// screen (lg+) the modal widens and the thread sits at the RIGHT of the post,
// each side scrolling on its own inside a viewport-tall card; narrower, the
// thread stacks under the post and the overlay scrolls.
import { notify } from '~/utils/notify'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import { parsePostLinkArtifact } from '~/utils/community/postLink'
import { publicPostUrl } from '~/utils/community/postUrl'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'
import type { PostCardPost } from '~/types/profileFeed'

const open = defineModel<boolean>('open', { default: false })

const props = withDefaults(defineProps<{
  post: PostCardPost | null
  authorName: string
  authorUsername?: string | null
  authorAvatar?: string | null
  authorCountryCode?: string | null
  authorAccentColor?: string | null
  authorProfileTheme?: unknown
  showFollow?: boolean
  following?: boolean
  /** While a nested media lightbox is up, block outside-press / Escape dismiss. */
  dismissible?: boolean
  /** Optional loading placeholder (PostModal fetch). */
  loading?: boolean
  /** The viewer owns this post and its parent owns the feed store: the card's menu
   *  offers pin, and delete is handed up instead of the card confirming it itself. */
  editable?: boolean
}>(), {
  authorUsername: null,
  authorAvatar: null,
  authorCountryCode: null,
  authorAccentColor: null,
  // Omit authorProfileTheme default — `unknown` rejects `null` in withDefaults.
  showFollow: false,
  following: false,
  dismissible: true,
  loading: false,
  editable: false
})

const emit = defineEmits<{
  follow: []
  delete: []
  pin: [pinned: boolean]
}>()

const { t } = useI18n({ useScope: 'global' })

// The thread follows the card: where the card is interactive (an interactions store
// is provided) its comments move into the column; elsewhere neither shows them.
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)
const showThread = computed(() => !!props.post && !!interactions)
const rail = ref<{ focusComposer: () => void } | null>(null)

const hasAsset = computed(() => {
  const post = props.post
  if (!post) return false
  return post.kind === 'widget'
    || post.kind === 'screen'
    || post.kind === 'workspace'
    || post.kind === 'link'
    || post.media.length > 0
})

const headerIcon = computed(() => {
  const kind = props.post?.kind
  if (kind === 'widget') return 'i-lucide-box'
  if (kind === 'screen') return 'i-lucide-layout-dashboard'
  if (kind === 'workspace') return 'i-lucide-layers'
  if (kind === 'link') return 'i-lucide-link'
  if (props.post?.media.length) return 'i-lucide-image'
  return 'i-lucide-message-circle'
})

const headerTitle = computed(() => {
  const post = props.post
  if (!post) return t('community.postPage.notFoundTitle')
  if (post.kind === 'widget') {
    const title = parseWidgetArtifact(post.artifact)?.title
    if (title) return title
  }
  if (post.kind === 'link') {
    const link = parsePostLinkArtifact(post.artifact)
    if (link?.title) return link.title
  }
  if (post.body?.trim()) {
    const line = post.body.trim().split(/\n/)[0] ?? ''
    return line.length > 72 ? `${line.slice(0, 69)}…` : line
  }
  return props.authorName
})

function close() {
  if (!props.dismissible) return
  open.value = false
}

const copied = ref(false)
async function copyLink() {
  if (!props.post || !import.meta.client) return
  const link = publicPostUrl(props.post.id)
  try {
    await navigator.clipboard.writeText(link)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1600)
  } catch {
    notify({ level: 'info', title: link })
  }
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value && props.dismissible) {
    e.stopPropagation()
    close()
  }
}

watch(open, (isOpen) => {
  if (!import.meta.client) return
  if (isOpen) window.addEventListener('keydown', onKey, true)
  else window.removeEventListener('keydown', onKey, true)
}, { immediate: true })

onBeforeUnmount(() => {
  if (import.meta.client) window.removeEventListener('keydown', onKey, true)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-[110] flex items-start justify-center overflow-y-auto bg-black/50 p-3 backdrop-blur-sm sm:p-6"
      @click.self="close"
    >
      <!-- Same shell as MarketplaceAssetPage. With the comments column it widens
           and, beside the post (lg+), fits the viewport so each side scrolls.
           Clipped with `clip` where supported: `hidden` would make the shell a
           scroll container and pin the thread's sticky "new comments" pill to it
           instead of to the overlay when the comments sit under the post. -->
      <div
        class="my-auto flex w-full max-w-4xl flex-col overflow-hidden rounded-[0.9rem] border supports-[overflow:clip]:overflow-clip border-[color-mix(in_oklch,var(--ui-color-neutral-500)_35%,transparent)] bg-default shadow-2xl"
        :class="showThread ? 'lg:max-h-[calc(100dvh-3rem)] lg:max-w-6xl' : ''"
      >
        <div class="flex shrink-0 items-center gap-2 border-b border-[color-mix(in_oklch,var(--ui-color-neutral-500)_30%,transparent)] px-3 py-2">
          <UIcon :name="headerIcon" class="size-4 shrink-0 text-primary" />
          <p class="min-w-0 flex-1 truncate text-sm font-semibold text-highlighted">
            {{ headerTitle }}
          </p>
          <UTooltip
            v-if="post"
            :text="copied ? t('community.post.linkCopied') : t('community.post.copyLink')"
          >
            <UButton
              :icon="copied ? 'i-lucide-check' : 'i-lucide-link-2'"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('community.post.copyLink')"
              @click="copyLink"
            />
          </UTooltip>
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('common.close')"
            @click="close"
          />
        </div>

        <div v-if="loading && !post" class="flex justify-center py-16">
          <UiLoadingSkeleton />
        </div>

        <div
          v-else-if="post"
          class="flex min-h-0 flex-1 flex-col lg:flex-row"
          :class="showThread ? 'lg:min-h-[min(28rem,calc(100dvh-6rem))]' : ''"
        >
          <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-3 sm:p-4">
            <CommunityPostCard
              :key="post.id"
              :post="post"
              :author-name="authorName"
              :author-username="authorUsername"
              :author-avatar="authorAvatar"
              :author-country-code="authorCountryCode"
              :author-accent-color="authorAccentColor"
              :author-profile-theme="authorProfileTheme"
              :variant="hasAsset ? 'focus' : 'card'"
              time-format="relative"
              interactive
              :external-comments="showThread"
              :show-follow="showFollow"
              :following="following"
              :editable="editable"
              class="rounded-none border-0 shadow-none"
              @follow="emit('follow')"
              @delete="emit('delete')"
              @pin="emit('pin', $event)"
              @comments="rail?.focusComposer()"
            />
          </div>
          <CommunityPostCommentsRail
            v-if="showThread"
            ref="rail"
            :post-id="post.id"
            :count="post.comment_count"
          />
        </div>

        <div v-else class="flex flex-col items-center gap-2 p-12 text-center">
          <UIcon name="i-lucide-message-circle-off" class="size-8 text-dimmed" />
          <p class="text-sm font-medium text-highlighted">{{ t('community.postPage.notFound') }}</p>
        </div>
      </div>
    </div>
  </Teleport>
</template>
