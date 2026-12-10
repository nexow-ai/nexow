<script setup lang="ts">
// Post-in-a-popup: fetch one post through the viewer's own session (RLS decides
// visibility — restricted posts resolve for allowed viewers) and render it in
// the asset-first CommunityPostAssetModal (same shell as MarketplaceAssetPage).
// Used by the You-tab inbox ("Open post") and the activity tiles' quoted posts,
// so neither has to leave its surface for the /p/<id> page.
//
// Marketplace-backed widget/screen/workspace posts open the listing page instead
// — same shell as clicking a catalogue card — so the community and marketplace
// never diverge on how a shared asset is presented.
import { PROFILE_PUBLIC_COLUMNS } from '~/account/profileColumns'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'
import { postListingAssetId } from '~/utils/community/postAssetId'
import type { Database } from '~/types/database.types'
import type { ProfileFeedMedia } from '~/types/profileFeed'

type PostRow = Database['public']['Tables']['profile_posts']['Row']
type AuthorRow = Database['public']['Tables']['profiles']['Row']

const postId = defineModel<string | null>('postId', { default: null })

const props = withDefaults(defineProps<{
  /** Opened from a comment (a reply or mention notification): the comments open with it. */
  startWithComments?: boolean
}>(), { startWithComments: false })

const { t } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient<Database>()
const { openMarketItem } = useMarketplacePanel()
const { recordPostView } = useRecordPostView()

const loading = ref(false)
// artifact widened to unknown: the recursive Json type trips TS2589 in spreads.
type LoadedPost = Omit<PostRow, 'artifact' | 'reaction_counts'> & { artifact: unknown, media: ProfileFeedMedia[] }
const post = ref<LoadedPost | null>(null)
const author = ref<AuthorRow | null>(null)

// The card's reaction bar / likers / comments read through this store, scoped
// to the single loaded post.
const postIds = computed(() => post.value ? [post.value.id] : [])
provide(PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions(postIds))

watch(postId, async (id) => {
  post.value = null
  author.value = null
  if (!id) return
  loading.value = true
  try {
    const { data: row } = await supabase.from('profile_posts').select('*').eq('id', id).maybeSingle()
    if (!row || postId.value !== id) return
    const listingId = postListingAssetId({ kind: row.kind, artifact: row.artifact })
    if (listingId) {
      // Hand off to the marketplace page and clear this modal so it doesn't
      // flash an empty/loading shell underneath.
      openMarketItem(listingId, { try: row.kind === 'widget', comments: props.startWithComments })
      postId.value = null
      return
    }
    const [{ data: authorRow }, { data: media }] = await Promise.all([
      supabase.from('profiles').select(PROFILE_PUBLIC_COLUMNS).eq('id', row.profile_id).maybeSingle(),
      supabase.from('profile_post_media').select('*').eq('post_id', row.id).order('position', { ascending: true })
    ])
    if (postId.value !== id) return
    post.value = { ...(row as unknown as Omit<PostRow, 'artifact' | 'reaction_counts'> & { artifact: unknown }), media: (media ?? []) as ProfileFeedMedia[] }
    author.value = (authorRow as AuthorRow | null) ?? null
    // Opened, not merely scrolled past. The listing branch above returned already:
    // record_asset_view counts the backing post's view on that path.
    void recordPostView(id)
  } finally {
    loading.value = false
  }
})

const authorName = computed(() =>
  author.value?.display_name || author.value?.username || t('community.post.unnamed')
)

// While the card's media lightbox is up, THIS modal must not dismiss — the
// lightbox is teleported outside the dialog, so its backdrop clicks would
// otherwise register as outside-presses and close both layers at once.
const lightboxDepth = useMediaLightboxDepth()

const open = computed({
  get: () => !!postId.value,
  set: (value: boolean) => { if (!value) postId.value = null }
})
</script>

<template>
  <CommunityPostAssetModal
    v-model:open="open"
    :post="post"
    :author-name="authorName"
    :author-username="author?.username"
    :author-avatar="author?.avatar_url"
    :author-country-code="author?.show_country_on_posts ? author?.country_code : null"
    :author-accent-color="author?.show_accent_on_posts ? author?.accent_color : null"
    :author-profile-theme="author?.profile_theme"
    :dismissible="lightboxDepth === 0"
    :loading="loading"
    :start-with-comments="startWithComments"
    @delete="postId = null"
  />
</template>
