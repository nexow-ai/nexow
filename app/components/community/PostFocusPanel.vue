<script setup lang="ts">
// Full interactive post surface for Discover overlays: the Explore desktop modal
// and the Feed Discover sidebar. Accepts an in-feed item when available; otherwise
// fetches by id (deep links, search results).
import { PROFILE_PUBLIC_COLUMNS } from '~/account/profileColumns'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'
import type { Database } from '~/types/database.types'
import type { CommunityFeedItem, ProfileFeedMedia } from '~/types/profileFeed'

const props = defineProps<{
  postId: string
  /** Row from the feed window — skips a fetch when present. */
  feedItem?: CommunityFeedItem | null
  showFollow?: boolean
}>()

const emit = defineEmits<{
  close: []
  follow: [post: CommunityFeedItem]
}>()

const { t } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient<Database>()
const { recordPostView } = useRecordPostView()

type LoadedPost = Omit<Database['public']['Tables']['profile_posts']['Row'], 'artifact' | 'reaction_counts'> & {
  artifact: unknown
  media: ProfileFeedMedia[]
}
type AuthorRow = Database['public']['Tables']['profiles']['Row']

const loading = ref(false)
const fetched = ref<LoadedPost | null>(null)
const fetchedAuthor = ref<AuthorRow | null>(null)

const postIds = computed(() => [props.postId])
provide(PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions(postIds))

watch(
  () => [props.postId, props.feedItem] as const,
  async ([id, item]) => {
    fetched.value = null
    fetchedAuthor.value = null
    // Before the feed-item shortcut below: an item handed over from the feed window
    // was still OPENED, and skipping the fetch must not skip the view.
    void recordPostView(id)
    if (item?.id === id) return
    if (!id) return
    loading.value = true
    try {
      const { data: row } = await supabase.from('profile_posts').select('*').eq('id', id).maybeSingle()
      if (!row || props.postId !== id) return
      const [{ data: authorRow }, { data: media }] = await Promise.all([
        supabase.from('profiles').select(PROFILE_PUBLIC_COLUMNS).eq('id', row.profile_id).maybeSingle(),
        supabase
          .from('profile_post_media')
          .select('*')
          .eq('post_id', row.id)
          .order('position', { ascending: true })
      ])
      if (props.postId !== id) return
      fetched.value = {
        ...(row as unknown as Omit<Database['public']['Tables']['profile_posts']['Row'], 'artifact' | 'reaction_counts'> & { artifact: unknown }),
        media: (media ?? []) as ProfileFeedMedia[]
      }
      fetchedAuthor.value = (authorRow as AuthorRow | null) ?? null
    } finally {
      loading.value = false
    }
  },
  { immediate: true }
)

const post = computed(() => {
  if (props.feedItem?.id === props.postId) return props.feedItem
  return fetched.value
})

const authorName = computed(() => {
  const item = props.feedItem
  if (item?.id === props.postId) {
    return item.author_display_name || item.author_username || t('community.post.unnamed')
  }
  const author = fetchedAuthor.value
  return author?.display_name || author?.username || t('community.post.unnamed')
})

const authorUsername = computed(() => {
  if (props.feedItem?.id === props.postId) return props.feedItem.author_username
  return fetchedAuthor.value?.username ?? null
})

const authorAvatar = computed(() => {
  if (props.feedItem?.id === props.postId) return props.feedItem.author_avatar_url
  return fetchedAuthor.value?.avatar_url ?? null
})

const authorCountryCode = computed(() => {
  if (props.feedItem?.id === props.postId) return props.feedItem.author_country_code
  return fetchedAuthor.value?.show_country_on_posts ? fetchedAuthor.value.country_code : null
})

const authorAccentColor = computed(() => {
  if (props.feedItem?.id === props.postId) return props.feedItem.author_accent_color
  return fetchedAuthor.value?.show_accent_on_posts ? fetchedAuthor.value.accent_color : null
})

const authorProfileTheme = computed(() => {
  if (props.feedItem?.id === props.postId) return props.feedItem.author_profile_theme
  return fetchedAuthor.value?.profile_theme ?? null
})

const followingAuthor = computed(() => {
  if (props.feedItem?.id === props.postId) return props.feedItem.following_author
  return false
})

function onFollow() {
  const item = post.value
  if (item && 'profile_id' in item) emit('follow', item as CommunityFeedItem)
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col bg-default">
    <div class="flex shrink-0 items-center justify-between gap-2 border-b border-default px-3 py-2">
      <UButton
        icon="i-lucide-x"
        :label="t('community.postFocus.close')"
        color="neutral"
        variant="ghost"
        size="xs"
        @click="emit('close')"
      />
      <span class="min-w-0 flex-1 truncate text-center text-xs font-medium text-muted">
        {{ t('community.postFocus.title') }}
      </span>
      <UButton
        :to="`/p/${postId}`"
        icon="i-lucide-maximize-2"
        :label="t('community.postFocus.openPermalink')"
        color="neutral"
        variant="subtle"
        size="xs"
        class="hidden sm:inline-flex"
      />
      <UButton
        :to="`/p/${postId}`"
        icon="i-lucide-maximize-2"
        color="neutral"
        variant="subtle"
        size="xs"
        square
        class="sm:hidden"
        :aria-label="t('community.postFocus.openPermalink')"
      />
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto">
      <div v-if="loading && !post" class="flex justify-center py-16">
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
        variant="card"
        time-format="relative"
        interactive
        :show-follow="showFollow && ('following_author' in post || !!fetchedAuthor)"
        :following="followingAuthor"
        class="rounded-none border-0 shadow-none"
        @follow="onFollow"
        @delete="emit('close')"
      />
      <div v-else-if="!loading" class="flex flex-col items-center gap-2 py-16 text-center">
        <UIcon name="i-lucide-message-circle-off" class="size-6 text-dimmed" />
        <p class="text-sm text-muted">{{ t('community.postPage.notFound') }}</p>
      </div>
    </div>
  </div>
</template>
