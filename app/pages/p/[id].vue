<script setup lang="ts">
// Public post permalink. SSR (like /<username>) so shares unfurl with OG tags;
// the card reuses the public-profile post renderer in read-only mode and links
// back to the author's profile for the interactive surface.
import type { PublicPostSnapshot } from '~/types/profileFeed'
import { publicPostUrl } from '~/utils/community/postUrl'

const route = useRoute()
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()

const postId = computed(() => String(route.params.id ?? ''))
const { data } = await useAsyncData(
  () => `public-post:${postId.value}`,
  () => $fetch<PublicPostSnapshot>(`/api/public-post/${postId.value}`),
  { watch: [postId] }
)

const post = computed(() => data.value?.post ?? null)
const author = computed(() => data.value?.author ?? null)

const authorName = computed(() =>
  author.value?.display_name || author.value?.username || t('community.post.unnamed')
)
const authorPath = computed(() => author.value?.username ? `/${author.value.username}` : '')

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
    <header class="flex shrink-0 items-center gap-3 border-b border-default px-3 py-2.5 sm:px-6">
      <NuxtLink to="/" class="flex shrink-0 items-center text-highlighted" aria-label="Home">
        <UiNexowMarkIcon size="sm" />
      </NuxtLink>
      <div class="ml-auto flex shrink-0 items-center gap-2">
        <UButton
          to="/community"
          icon="i-lucide-users"
          color="neutral"
          variant="ghost"
          size="xs"
        >
          {{ t('community.publicPage.title') }}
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
      <template v-if="post">
        <CommunityPostCard
          :post="post"
          :author-name="authorName"
          :author-username="author?.username"
          :author-avatar="author?.avatar_url"
          :author-country-code="author?.show_country_on_posts ? author?.country_code : null"
          :author-accent-color="author?.show_accent_on_posts ? author?.accent_color : null"
          :author-profile-theme="author?.profile_theme"
        />
        <div class="mt-4 flex items-center justify-center gap-2">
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
