<script setup lang="ts">
// Public post permalink. SSR (like /<username>) so shares unfurl with OG tags;
// the card reuses the public-profile post renderer in read-only mode and links
// back to the author's profile for the interactive surface.
import { PROFILE_PUBLIC_COLUMNS } from '~/account/profileColumns'
import type { PublicPostSnapshot } from '~/types/profileFeed'
import type { Database } from '~/types/database.types'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { publicPostUrl } from '~/utils/community/postUrl'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'

const route = useRoute()
const router = useRouter()
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const { isPhone } = usePhoneLayout()

const postId = computed(() => String(route.params.id ?? ''))
const postSnapshot = import.meta.server
  ? await useAsyncData(
      () => `public-post:${postId.value}`,
      () => $fetch<PublicPostSnapshot>(`/api/public-post/${postId.value}`),
      { watch: [postId] }
    )
  : useAsyncData(
      () => `public-post:${postId.value}`,
      () => $fetch<PublicPostSnapshot>(`/api/public-post/${postId.value}`),
      { lazy: true, watch: [postId] }
    )
const { data, pending } = postSnapshot

// The anonymous snapshot only ever serves public posts (its service-role query
// filters to visibility = 'public'). When it comes back empty for a signed-in
// viewer, retry through their own Supabase session: RLS knows whether they
// follow / are a friend of the author, so restricted permalinks still resolve.
const supabase = useSupabaseClient<Database>()
const restricted = ref<PublicPostSnapshot | null>(null)

watchEffect(async () => {
  if (import.meta.server) return
  const id = postId.value
  if (!id || pending.value || data.value?.post || !auth.isAuthenticated.value) return
  if (restricted.value?.post?.id === id) return
  const { data: row } = await supabase.from('profile_posts').select('*').eq('id', id).maybeSingle()
  if (!row || postId.value !== id) return
  const [{ data: postAuthor }, { data: media }] = await Promise.all([
    supabase.from('profiles').select(PROFILE_PUBLIC_COLUMNS).eq('id', row.profile_id).maybeSingle(),
    supabase.from('profile_post_media').select('*').eq('post_id', row.id).order('position', { ascending: true })
  ])
  restricted.value = { post: { ...row, media: media ?? [] }, author: postAuthor ?? null }
})

const post = computed(() => data.value?.post ?? restricted.value?.post ?? null)
const author = computed(() => data.value?.author ?? restricted.value?.author ?? null)
const postLoading = computed(() => pending.value && !data.value)

// Client-side only (the composable guards): the SSR render of this page is what a
// crawler or an unfurler fetches, and neither of those read a post.
const { recordPostView } = useRecordPostView()
watch(post, (value) => { void recordPostView(value?.id) }, { immediate: true })

const postIds = computed(() => post.value ? [post.value.id] : [])
provide(PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions(postIds))

const fromSurface = computed(() => {
  const from = String(route.query.from ?? '')
  return from === 'discover' || from === 'feed' ? from : null
})
const showBack = computed(() => isPhone.value || !!fromSurface.value)

function goBack() {
  if (fromSurface.value === 'feed') {
    void navigateTo({ path: '/community/feed', query: { post: postId.value } })
    return
  }
  if (fromSurface.value === 'discover') {
    if (import.meta.client && window.history.length > 1) {
      router.back()
      return
    }
    void navigateTo({ path: '/', query: { community: 'discover', view: 'explore', post: postId.value } })
    return
  }
  if (import.meta.client && window.history.length > 1) router.back()
  else void navigateTo('/community')
}

const authorName = computed(() =>
  author.value?.display_name || author.value?.username || t('community.post.unnamed')
)
const authorPath = computed(() => author.value?.username ? `/${author.value.username}` : '')
const headerTitle = computed(() => post.value ? authorName.value : t('community.postPage.notFoundTitle'))

useProfilePageTheme(() => author.value
  ? { profile_theme: author.value.profile_theme, profile_theme_preset: author.value.profile_theme_preset }
  : null)

const shareUrl = computed(() => post.value ? publicPostUrl(post.value.id) : '')
const title = computed(() => post.value
  ? t('community.postPage.title', { name: authorName.value })
  : t('community.postPage.notFoundTitle'))
const description = computed(() => {
  const body = post.value?.body?.trim()
  if (body) return body.length > 160 ? `${body.slice(0, 157)}…` : body
  return t('community.postPage.fallbackDescription', { name: authorName.value })
})
const ogImage = computed(() => post.value?.media.find((m) => m.media_type === 'image')?.url ?? author.value?.avatar_url ?? null)

useHead(() => ({
  title: title.value,
  meta: [
    { name: 'description', content: description.value },
    { property: 'og:title', content: title.value },
    { property: 'og:description', content: description.value },
    ...(shareUrl.value ? [{ property: 'og:url', content: shareUrl.value }] : []),
    ...(ogImage.value ? [{ property: 'og:image', content: ogImage.value }] : [])
  ]
}))
</script>

<template>
  <main class="flex min-h-dvh flex-col bg-default text-default">
    <header class="grid h-14 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-b border-default bg-default/95 px-3 sm:px-6">
      <div class="flex min-w-0 items-center gap-3">
        <UButton
          v-if="showBack"
          icon="i-lucide-arrow-left"
          color="neutral"
          variant="soft"
          size="xs"
          class="shrink-0 font-medium"
          :aria-label="t('community.postPage.back')"
          @click="goBack"
        >
          <span class="hidden sm:inline">{{ t('community.postPage.back') }}</span>
        </UButton>
        <UButton
          v-else
          to="/"
          icon="i-lucide-layout-dashboard"
          color="neutral"
          variant="soft"
          size="xs"
          class="shrink-0 font-medium"
          :aria-label="t('community.publicPage.dashboard')"
        >
          <span class="hidden sm:inline">{{ t('community.publicPage.dashboard') }}</span>
        </UButton>
        <div class="hidden h-5 w-px shrink-0 bg-border sm:block" />
        <div class="flex min-w-0 items-center gap-2">
          <UiNexowMarkIcon size="sm" class="shrink-0 text-highlighted" />
          <h1 class="truncate text-sm font-semibold text-highlighted">{{ headerTitle }}</h1>
        </div>
      </div>
      <div class="ml-auto flex shrink-0 items-center gap-2">
        <UButton
          to="/community"
          :icon="COMMUNITY_ICON"
          color="neutral"
          variant="soft"
          size="xs"
        >
          <span class="hidden sm:inline">{{ t('community.publicPage.title') }}</span>
        </UButton>
        <AccountProfileHeaderMenu v-if="auth.isAuthenticated.value" />
        <UButton
          v-else
          icon="i-lucide-user-plus"
          color="primary"
          variant="solid"
          size="xs"
          @click="openAuth('email')"
        >
          {{ t('account.profile.signUp') }}
        </UButton>
      </div>
    </header>

    <div class="mx-auto w-full max-w-xl flex-1 px-3 py-6 sm:px-6 sm:py-10">
      <div v-if="postLoading" class="flex flex-col items-center gap-3 py-16 text-center">
        <div class="flex size-11 items-center justify-center rounded-full border border-default bg-muted/40">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
        </div>
        <p class="text-sm font-medium text-muted">{{ t('community.navigation.openingPost') }}</p>
      </div>

      <template v-else-if="post">
        <CommunityPostCard
          :post="post"
          :author-name="authorName"
          :author-username="author?.username"
          :author-avatar="author?.avatar_url"
          :author-country-code="author?.show_country_on_posts ? author?.country_code : null"
          :author-accent-color="author?.show_accent_on_posts ? author?.accent_color : null"
          :author-profile-theme="author?.profile_theme"
          variant="card"
          time-format="relative"
          interactive
          @delete="void navigateTo('/community')"
        />
        <div class="mt-4 flex flex-wrap items-center justify-center gap-2">
          <CommunityShareMenu
            :url="shareUrl"
            :text="description"
            :title="title"
            :copied-title="t('community.post.linkCopied')"
            :label="t('community.share.share')"
            color="neutral"
            variant="subtle"
            size="sm"
          />
          <UButton
            v-if="authorPath"
            :to="authorPath"
            icon="i-lucide-user"
            color="neutral"
            variant="subtle"
            size="sm"
          >
            {{ t('community.postPage.viewProfile', { name: authorName }) }}
          </UButton>
          <UButton to="/" icon="i-lucide-layout-dashboard" color="primary" variant="soft" size="sm">
            {{ t('community.postPage.openApp') }}
          </UButton>
        </div>
      </template>

      <div v-else class="flex flex-col items-center gap-3 py-16 text-center">
        <UIcon name="i-lucide-message-circle-off" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ t('community.postPage.notFound') }}</p>
        <UButton to="/" color="primary" variant="soft" size="sm">
          {{ t('community.postPage.openApp') }}
        </UButton>
      </div>
    </div>

    <AccountAuthModal />
  </main>
</template>
