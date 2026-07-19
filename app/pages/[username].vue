<script setup lang="ts">
import type { PublicProfileSnapshot } from '~/types/profileFeed'
import { notify } from '~/utils/notify'
import { publicProfileUrl } from '~/utils/profile/publicUrl'

const route = useRoute()
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const username = computed(() => String(route.params.username ?? '').replace(/^@/, '').toLowerCase())
const { data } = await useAsyncData(
  () => `public-profile:${username.value}`,
  () => $fetch<PublicProfileSnapshot>(`/api/public-profile/${username.value}`),
  { watch: [username] }
)

const ssrProfile = computed(() => data.value?.profile ?? null)
const posts = computed(() => data.value?.posts ?? [])

// Live profile row: seeds from SSR, then patches on `profiles` UPDATE so metadata
// + theme changes stream in without a reload.
const { profile: liveProfile } = useProfileRealtime(ssrProfile)
const profile = computed(() => liveProfile.value ?? ssrProfile.value)

useProfilePageTheme(() => profile.value
  ? { profile_theme: profile.value.profile_theme, profile_theme_preset: profile.value.profile_theme_preset }
  : null)

const liveRoom = useProfileLiveRoom(() => profile.value?.id ?? null)
const {
  floatingEvents,
  remoteCursors,
  viewerCount,
  sendReaction,
  sendSticker,
  broadcastCursor
} = liveRoom

function onPagePointerMove(event: PointerEvent) {
  if (!profile.value?.id) return
  const target = event.currentTarget as HTMLElement
  const rect = target.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  broadcastCursor(
    (event.clientX - rect.left) / rect.width,
    (event.clientY - rect.top) / rect.height
  )
}

function onLiveReaction(emoji: string) {
  sendReaction(emoji, Math.random() * 0.8 + 0.1, Math.random() * 0.5 + 0.2)
}

function onLiveSticker(stickerId: string) {
  sendSticker(stickerId, Math.random() * 0.8 + 0.1, Math.random() * 0.5 + 0.2)
}

// Right-click context menu: react / drop a sticker exactly where the visitor
// clicked (unlike the bottom bar, which scatters them randomly). Drop coords are
// normalized against the page rect — the same space the floating overlay renders
// in — so the mark lands under the cursor for everyone in the room.
const menuOpen = ref(false)
const menuX = ref(0)
const menuY = ref(0)
const dropX = ref(0.5)
const dropY = ref(0.5)

function onPageContextMenu(event: MouseEvent) {
  if (!profile.value?.id) return
  const target = event.currentTarget as HTMLElement
  const rect = target.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  event.preventDefault()
  dropX.value = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
  dropY.value = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
  menuX.value = event.clientX
  menuY.value = event.clientY
  menuOpen.value = true
}

function onMenuReaction(emoji: string) {
  sendReaction(emoji, dropX.value, dropY.value)
}

function onMenuSticker(stickerId: string) {
  sendSticker(stickerId, dropX.value, dropY.value)
}

const publicUrl = computed(() => {
  const handle = profile.value?.username
  if (!handle) return ''
  return publicProfileUrl(handle)
})

async function copyProfileLink() {
  if (!publicUrl.value || !navigator?.clipboard) return
  await navigator.clipboard.writeText(publicUrl.value)
  notify({ level: 'success', title: t('account.profile.publicLinkCopied') })
}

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
    ...(publicUrl.value ? [{ property: 'og:url', content: publicUrl.value }] : []),
    ...(profile.value?.avatar_url ? [{ property: 'og:image', content: profile.value.avatar_url }] : [])
  ]
}))
</script>

<template>
  <main
    id="public-profile-page"
    class="relative flex h-dvh flex-col bg-default text-default"
    @pointermove="onPagePointerMove"
    @contextmenu="onPageContextMenu"
  >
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

      <div class="ml-auto flex shrink-0 items-center gap-2 lg:ml-0">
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

    <AccountProfileLiveReactions :events="floatingEvents" />
    <AccountProfileLiveCursors :cursors="remoteCursors" />
    <AccountProfileLiveBar
      :viewer-count="viewerCount"
      @reaction="onLiveReaction"
      @sticker="onLiveSticker"
    />
    <AccountProfileContextMenu
      :open="menuOpen"
      :x="menuX"
      :y="menuY"
      :viewer-count="viewerCount"
      @close="menuOpen = false"
      @reaction="onMenuReaction"
      @sticker="onMenuSticker"
      @copy-link="copyProfileLink"
    />

    <AccountAuthModal />
  </main>
</template>
