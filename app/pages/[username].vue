<script setup lang="ts">
import type { PublicProfileSnapshot } from '~/types/profileFeed'

const route = useRoute()
const username = computed(() => String(route.params.username ?? '').replace(/^@/, '').toLowerCase())
const { data } = await useAsyncData(
  () => `public-profile:${username.value}`,
  () => $fetch<PublicProfileSnapshot>(`/api/public-profile/${username.value}`),
  { watch: [username] }
)

const profile = computed(() => data.value?.profile ?? null)
const posts = computed(() => data.value?.posts ?? [])
const title = computed(() => {
  if (!profile.value) return username.value ? `@${username.value} · NEXOW` : 'NEXOW profile'
  const name = profile.value.display_name || profile.value.username
  return `${name} (@${profile.value.username}) · NEXOW`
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
  <main class="min-h-screen bg-default text-default">
    <div class="min-h-screen px-3 py-4 sm:px-6 lg:w-1/2 lg:px-8 lg:py-8">
      <div class="mb-4 flex items-center justify-between gap-3">
        <NuxtLink to="/" class="flex items-center gap-2 text-sm font-semibold text-highlighted">
          <UiNexowMarkIcon size="sm" />
          <span>NEXOW</span>
        </NuxtLink>
        <UButton
          to="/"
          icon="i-lucide-layout-dashboard"
          color="neutral"
          variant="subtle"
          size="xs"
        >
          {{ $t('account.profile.openApp') }}
        </UButton>
      </div>

      <AccountPublicProfile
        :username="username"
        :initial-profile="profile"
        :initial-posts="posts"
      />
    </div>
  </main>
</template>
