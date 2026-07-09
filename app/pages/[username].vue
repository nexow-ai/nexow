<script setup lang="ts">
import type { PublicProfileSnapshot } from '~/types/profileFeed'

const route = useRoute()
const { t } = useI18n()
const username = computed(() => String(route.params.username ?? '').replace(/^@/, '').toLowerCase())
const { data } = await useAsyncData(
  () => `public-profile:${username.value}`,
  () => $fetch<PublicProfileSnapshot>(`/api/public-profile/${username.value}`),
  { watch: [username] }
)

const profile = computed(() => data.value?.profile ?? null)
const posts = computed(() => data.value?.posts ?? [])

useProfilePageTheme(() => profile.value?.profile_theme_preset)

// Mobile: a single column at a time, toggled by the tab bar. On lg+ both halves
// show side by side and this is ignored.
type ProfileTab = 'profile' | 'community'
const activeTab = ref<ProfileTab>('profile')
const tabItems = computed(() => [
  { value: 'profile', label: t('account.profile.community.tabProfile'), icon: 'i-lucide-user' },
  { value: 'community', label: t('account.profile.community.tabCommunity'), icon: 'i-lucide-orbit' }
])

const title = computed(() => {
  if (!profile.value) return username.value ? `@${username.value}` : 'Profile'
  const name = profile.value.display_name || profile.value.username
  return `${name} (@${profile.value.username})`
})
const description = computed(() =>
  profile.value?.description || 'Follow this Nexow user public feed.'
)

useHead(() => ({
  title: title.value,
  meta: [
    { name: 'description', content: description.value },
    { property: 'og:title', content: title.value },
    { property: 'og:description', content: description.value },
    ...(profile.value?.avatar_url ? [{ property: 'og:image', content: profile.value.avatar_url }] : [])
  ]
}))
</script>

<template>
  <main id="public-profile-page" class="flex h-dvh flex-col bg-default text-default">
    <header class="flex shrink-0 items-center gap-3 border-b border-default px-3 py-2.5 sm:px-6">
      <NuxtLink to="/" class="flex shrink-0 items-center text-highlighted" aria-label="Home">
        <UiNexowMarkIcon size="sm" />
      </NuxtLink>

      <div class="mx-auto w-full max-w-xs lg:hidden">
        <UiSegmentedControl
          fill
          size="sm"
          :model-value="activeTab"
          :items="tabItems"
          @update:model-value="activeTab = ($event as ProfileTab)"
        />
      </div>

      <UButton
        to="/"
        icon="i-lucide-layout-dashboard"
        color="neutral"
        variant="subtle"
        size="xs"
        class="ml-auto shrink-0 lg:ml-0"
      >
        {{ $t('account.profile.openApp') }}
      </UButton>
    </header>

    <div class="flex min-h-0 flex-1">
      <section
        class="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6 lg:w-1/2 lg:flex-none lg:border-r lg:border-default lg:px-8 lg:py-8"
        :class="{ 'hidden lg:block': activeTab !== 'profile' }"
      >
        <AccountPublicProfile
          :username="username"
          :initial-profile="profile"
          :initial-posts="posts"
        />
      </section>

      <section
        class="min-h-0 flex-1 overflow-y-auto lg:w-1/2 lg:flex-none"
        :class="{ 'hidden lg:block': activeTab !== 'community' }"
      >
        <AccountProfileCommunity :profile="profile" />
      </section>
    </div>
  </main>
</template>
