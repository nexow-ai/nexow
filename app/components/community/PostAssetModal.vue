<script setup lang="ts">
// Asset-first post modal — Explore desktop click + inbox/activity popups for
// posts that are NOT marketplace listings (text/media/link, or legacy widget
// shares without an assetId). Listing-backed posts open MarketplaceAssetPage
// instead so community and catalogue share one shell.
//
// Asset posts use a Marketplace-width scrollable dialog with a tall widget
// stage (focus variant + eager preview). Text-only posts keep a content-
// hugging dialog so they don't inherit a hollow stage.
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
  if (hasAsset.value) {
    return {
      // Match the Marketplace listing shell width; scroll the body so a tall
      // widget stage (≈58vh) still leaves room for chrome below.
      content: 'max-w-4xl w-full p-0 gap-0 overflow-hidden sm:max-w-4xl',
      body: 'max-h-[min(92vh,960px)] overflow-y-auto p-0'
    }
  }
  return {
    content: 'max-w-[min(96vw,40rem)] w-full p-0 gap-0 overflow-hidden sm:max-w-[min(96vw,40rem)]',
    body: 'max-h-[min(80vh,720px)] overflow-y-auto p-0'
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
