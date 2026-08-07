<script setup lang="ts">
// Asset-first post modal — Explore desktop click + inbox/activity popups for
// posts that are NOT marketplace listings (text/media/link, or legacy widget
// shares without an assetId). Listing-backed posts open MarketplaceAssetPage
// instead so community and catalogue share one shell.
//
// Sized like an Explore tile: compact width, content-hugging height (theme
// body is flex-1 — pin grow-0 so the dialog doesn't hollow out). The focus
// PostCard fills a square preview stage inside.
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
  /** While a nested media lightbox is up, block outside-press dismiss. */
  dismissible?: boolean
  /** Optional loading placeholder (PostModal fetch). */
  loading?: boolean
}>(), {
  authorUsername: null,
  authorAvatar: null,
  authorCountryCode: null,
  authorAccentColor: null,
  // Omit authorProfileTheme default — `unknown` rejects `null` in withDefaults.
  showFollow: false,
  following: false,
  dismissible: true,
  loading: false
})

const emit = defineEmits<{
  follow: []
  delete: []
}>()

const { t } = useI18n({ useScope: 'global' })

const hasAsset = computed(() => {
  const post = props.post
  if (!post) return false
  return post.kind === 'widget'
    || post.kind === 'screen'
    || post.kind === 'workspace'
    || post.kind === 'link'
    || post.media.length > 0
})

const modalUi = computed(() => {
  // Default modal is already max-w-lg; keep asset posts in that band so a
  // square preview reads as one tile. Explicit flex-none beats theme body
  // flex-1, which was stretching the dialog to max-h and leaving a void
  // under short chrome.
  const shell = 'w-full max-w-md p-0 gap-0 overflow-hidden divide-y-0 sm:max-w-md'
  const body = 'flex-none grow-0 overflow-y-auto p-0 max-h-[min(85dvh,40rem)]'
  if (hasAsset.value) return { content: shell, body }
  return {
    content: 'w-full max-w-sm p-0 gap-0 overflow-hidden divide-y-0 sm:max-w-sm',
    body: 'flex-none grow-0 overflow-y-auto p-0 max-h-[min(80dvh,36rem)]'
  }
})
</script>

<template>
  <UiModal
    :open="open"
    :ui="modalUi"
    :dismissible="dismissible"
    @update:open="(value: boolean) => { if (!value) open = false }"
  >
    <template #body>
      <div v-if="loading && !post" class="flex justify-center py-10">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
      </div>
      <CommunityPostCard
        v-else-if="post"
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
        :show-follow="showFollow"
        :following="following"
        class="rounded-none border-0 shadow-none"
        @follow="emit('follow')"
        @delete="emit('delete')"
      />
      <div v-else class="flex flex-col items-center gap-2 py-10 text-center">
        <UIcon name="i-lucide-message-circle-off" class="size-6 text-dimmed" />
        <p class="text-sm text-muted">{{ t('community.postPage.notFound') }}</p>
      </div>
    </template>
  </UiModal>
</template>
