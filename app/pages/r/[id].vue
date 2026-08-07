<script setup lang="ts">
// Public chat room permalink. SSR (like /<username> and /p/[id]) so shares
// unfurl with OG tags. Only ever resolves a main/public room through the
// anonymous snapshot (server/api/public-room/[id].get.ts is service-role but
// deliberately excludes private rooms outright) — a signed-in viewer who is
// actually a member of a private room still resolves it, via a client-side
// retry through their own RLS-scoped session, mirroring /p/[id].vue's
// restricted-post retry.
import type { PublicRoomSnapshot } from '~/types/chatRoom'
import type { Database } from '~/types/database.types'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { publicRoomUrl } from '~/utils/community/roomUrl'
import { useChatRooms } from '~/composables/community/useChatRooms'

const route = useRoute()
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()

const roomId = computed(() => String(route.params.id ?? ''))
const roomSnapshot = import.meta.server
  ? await useAsyncData(
      () => `public-room:${roomId.value}`,
      () => $fetch<PublicRoomSnapshot>(`/api/public-room/${roomId.value}`),
      { watch: [roomId] }
    )
  : useAsyncData(
      () => `public-room:${roomId.value}`,
      () => $fetch<PublicRoomSnapshot>(`/api/public-room/${roomId.value}`),
      { lazy: true, watch: [roomId] }
    )
const { data, pending } = roomSnapshot

// The anonymous snapshot only ever serves main/public rooms. When it comes
// back empty for a signed-in viewer, retry through their own session — RLS
// resolves a private room they're actually a member of.
const supabase = useSupabaseClient<Database>()
const restricted = ref<PublicRoomSnapshot['room'] | null>(null)
const restrictedIsMember = ref(false)

watchEffect(async () => {
  if (import.meta.server) return
  const id = roomId.value
  if (!id || pending.value || data.value?.room || !auth.isAuthenticated.value) return
  if (restricted.value?.id === id) return
  const { data: row } = await supabase
    .from('chat_rooms')
    .select('id, kind, title, description, cover_url, cover_kind, member_count, message_count, asset_count, created_at')
    .eq('id', id)
    .maybeSingle()
  if (!row || roomId.value !== id) return
  restricted.value = {
    id: row.id,
    kind: row.kind as 'main' | 'public',
    title: row.title,
    description: row.description,
    coverUrl: row.cover_url,
    coverKind: row.cover_kind as 'image' | 'video' | null,
    memberCount: row.member_count,
    messageCount: row.message_count,
    assetCount: row.asset_count,
    onlineCount: 0,
    createdAt: row.created_at
  }
  // Resolving at all through the viewer's own RLS means they can already
  // read it — for a private room that's only true because they're a member.
  restrictedIsMember.value = true
})

const room = computed(() => data.value?.room ?? restricted.value ?? null)
const creator = computed(() => data.value?.creator ?? null)
const roomLoading = computed(() => pending.value && !data.value)

const { joinRoom } = useChatRooms()
const isMember = ref(false)
const joining = ref(false)

watchEffect(async () => {
  if (import.meta.server) return
  const uid = auth.userId.value
  const id = room.value?.id
  if (!uid || !id) { isMember.value = false; return }
  if (restrictedIsMember.value && restricted.value?.id === id) { isMember.value = true; return }
  if (room.value?.kind === 'main') { isMember.value = true; return }
  const { data: membership } = await supabase
    .from('chat_room_members')
    .select('room_id')
    .eq('room_id', id)
    .eq('profile_id', uid)
    .maybeSingle()
  isMember.value = !!membership
})

async function onOpen() {
  await navigateTo({ path: '/', query: { community: 'chat', room: room.value?.id } })
}

async function onJoin() {
  const id = room.value?.id
  if (!id) return
  joining.value = true
  try {
    const { error } = await joinRoom(id)
    if (!error) isMember.value = true
    await onOpen()
  } finally {
    joining.value = false
  }
}

const creatorName = computed(() =>
  creator.value?.display_name || creator.value?.username || t('community.post.unnamed')
)
const headerTitle = computed(() => room.value ? room.value.title : t('community.roomPage.notFoundTitle'))

const shareUrl = computed(() => room.value ? publicRoomUrl(room.value.id) : '')
const title = computed(() => room.value
  ? t('community.roomPage.title', { title: room.value.title })
  : t('community.roomPage.notFoundTitle'))
const description = computed(() => {
  const body = room.value?.description?.trim()
  if (body) return body.length > 160 ? `${body.slice(0, 157)}…` : body
  return t('community.roomPage.fallbackDescription')
})
const ogImage = computed(() => (room.value?.coverKind === 'image' ? room.value.coverUrl : null) ?? creator.value?.avatar_url ?? null)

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
          :to="{ path: '/community', query: { community: 'chat' } }"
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
      <div v-if="roomLoading" class="flex flex-col items-center gap-3 py-16 text-center">
        <div class="flex size-11 items-center justify-center rounded-full border border-default bg-muted/40">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
        </div>
        <p class="text-sm font-medium text-muted">{{ t('community.navigation.openingCommunity') }}</p>
      </div>

      <template v-else-if="room">
        <div class="overflow-hidden rounded-2xl border border-default">
          <div class="relative flex h-40 items-center justify-center overflow-hidden bg-elevated sm:h-56">
            <video
              v-if="room.coverKind === 'video'"
              :src="room.coverUrl ?? undefined"
              muted
              playsinline
              autoplay
              loop
              preload="metadata"
              class="size-full object-cover"
            />
            <img v-else-if="room.coverUrl" :src="room.coverUrl" alt="" class="size-full object-cover">
            <UIcon v-else :name="room.kind === 'main' ? 'i-lucide-flame' : 'i-lucide-globe'" class="size-12 text-dimmed" />
            <span
              v-if="room.onlineCount > 0"
              class="absolute right-3 top-3 flex items-center gap-1 rounded-full bg-default/90 px-2 py-1 text-xs font-medium text-success shadow-sm backdrop-blur"
            >
              <span class="size-1.5 rounded-full bg-success" />
              {{ t('community.chat.stats.online', { n: room.onlineCount }) }}
            </span>
          </div>

          <div class="flex flex-col gap-3 p-4 sm:p-6">
            <div>
              <h2 class="text-lg font-semibold text-highlighted">{{ room.title }}</h2>
              <p v-if="creator" class="text-xs text-dimmed">
                {{ t('community.roomPage.createdBy', { name: creatorName }) }}
              </p>
            </div>
            <p v-if="room.description" class="text-sm text-muted">{{ room.description }}</p>

            <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-dimmed">
              <span class="flex items-center gap-1">
                <UIcon name="i-lucide-users" class="size-3.5" />
                {{ t('community.chat.directory.memberCount', { n: room.memberCount }) }}
              </span>
              <span class="flex items-center gap-1">
                <UIcon name="i-lucide-image" class="size-3.5" />
                {{ t('community.chat.stats.assets', { n: room.assetCount }) }}
              </span>
              <span class="flex items-center gap-1">
                <UIcon name="i-lucide-message-square" class="size-3.5" />
                {{ t('community.chat.stats.messages', { n: room.messageCount }) }}
              </span>
            </div>

            <div class="mt-1 flex flex-wrap items-center gap-2">
              <CommunityShareMenu
                :url="shareUrl"
                :title="room.title"
                :text="description"
                :copied-title="t('community.share.linkCopied')"
                :label="t('community.share.share')"
                color="neutral"
                variant="subtle"
                size="sm"
              />
              <UButton
                v-if="!auth.isAuthenticated.value"
                icon="i-lucide-user-plus"
                color="primary"
                variant="soft"
                size="sm"
                @click="openAuth('email')"
              >
                {{ t('community.roomPage.signInToJoin') }}
              </UButton>
              <UButton
                v-else-if="isMember"
                icon="i-lucide-arrow-right"
                color="primary"
                variant="soft"
                size="sm"
                @click="onOpen"
              >
                {{ t('community.roomPage.open') }}
              </UButton>
              <UButton
                v-else
                icon="i-lucide-log-in"
                color="primary"
                variant="soft"
                size="sm"
                :loading="joining"
                @click="onJoin"
              >
                {{ t('community.roomPage.join') }}
              </UButton>
            </div>
          </div>
        </div>
      </template>

      <div v-else class="flex flex-col items-center gap-3 py-16 text-center">
        <UIcon name="i-lucide-door-closed" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ t('community.roomPage.notFound') }}</p>
        <UButton to="/" color="primary" variant="soft" size="sm">
          {{ t('community.roomPage.openApp') }}
        </UButton>
      </div>
    </div>

    <AccountAuthModal />
  </main>
</template>
