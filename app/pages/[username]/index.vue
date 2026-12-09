<script setup lang="ts">
// Public profile page. The profile itself — hero, tabs (Posts / Widgets /
// Activity / Dashboards / Boards / Replies / Likes) and every action on it —
// is AccountProfileSurface, the same component the Community panel renders for
// your own profile and for a peeked one. What stays here is what only a PAGE
// has: the SSR snapshot, the page chrome, the profile theme, SEO, the deep-link
// (?tab= / ?board=) mirror, and the live room (floating reactions, cursors,
// presence) overlaying it all.
import { notify } from '~/utils/notify'
import { publicProfileBoardsUrl, publicProfilePath, publicProfileUrl, publicShareOrigin } from '~/utils/profile/publicUrl'
import { asProfileTab, type ProfileTab } from '~/utils/profile/tabs'
import type { PublicProfileSnapshot } from '~/types/profileFeed'

const route = useRoute()
const { t } = useI18n({ useScope: 'global' })
const username = computed(() => String(route.params.username ?? '').replace(/^@/, '').toLowerCase())
const profileSnapshot = import.meta.server
  ? await useAsyncData(
      () => `public-profile:${username.value}`,
      () => $fetch<PublicProfileSnapshot>(`/api/public-profile/${username.value}`),
      { watch: [username] }
    )
  : useAsyncData(
      () => `public-profile:${username.value}`,
      () => $fetch<PublicProfileSnapshot>(`/api/public-profile/${username.value}`),
      { lazy: true, watch: [username] }
    )
const { data, pending, error: profileError } = profileSnapshot

// An unknown handle is a missing page, not an empty profile: answer 404 so
// crawlers drop it instead of indexing a blank "@whatever" (every unmatched
// path lands here — /privacy, /terms, /sitemap.xml before it had a route).
// A lookup that failed is NOT a missing profile: that stays a server error.
if (
  import.meta.server
  && (profileError.value ? profileError.value.statusCode === 404 : !data.value?.profile)
) {
  const event = useRequestEvent()
  if (event) setResponseStatus(event, 404, 'Profile not found')
}

const ssrProfile = computed(() => data.value?.profile ?? null)
const profileLoading = computed(() => pending.value && !data.value)

// Live profile row: seeds from SSR, then patches on `profiles` UPDATE so metadata
// + theme changes stream in without a reload.
const { profile: liveProfile } = useProfileRealtime(ssrProfile)
const profile = computed(() => liveProfile.value ?? ssrProfile.value)

useProfilePageTheme(() => profile.value
  ? { profile_theme: profile.value.profile_theme, profile_theme_preset: profile.value.profile_theme_preset }
  : null)

// --- tabs ------------------------------------------------------------------
const tab = ref<ProfileTab>('posts')
const activeBoardId = ref<string | null>(null)

const publicBoards = computed(() => data.value?.boards ?? [])
const featuredBoardId = computed(() =>
  publicBoards.value.find((entry) => entry.board.is_featured)?.board.id ?? null
)

function boardIdFromQuery(query: Record<string, unknown>): string | null {
  const raw = query.board ?? query.boardId
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' && value.length ? value : null
}

const router = useRouter()
let queryBootstrapped = false
let applyingQuery = false
let syncingQuery = false

function syncProfileQuery() {
  if (!import.meta.client || syncingQuery) return
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(route.query)) {
    if (key === 'tab' || key === 'board' || key === 'boardId') continue
    if (typeof value === 'string') next[key] = value
  }
  // Default tab is posts — omit it from the URL. Boards always carry the board id
  // when known so shared links stay accurate.
  if (tab.value !== 'posts') next.tab = tab.value
  if (tab.value === 'boards' && activeBoardId.value) next.board = activeBoardId.value

  const prevTab = typeof route.query.tab === 'string' ? route.query.tab : undefined
  const prevBoard = typeof route.query.board === 'string'
    ? route.query.board
    : typeof route.query.boardId === 'string' ? route.query.boardId : undefined
  if (prevTab === next.tab && prevBoard === next.board) return

  syncingQuery = true
  void router.replace({ query: next }).finally(() => { syncingQuery = false })
}

// Apply ?tab= / ?board= once boards+profile are known. When ?tab is absent and a
// featured board exists, open Boards so the featured board is discoverable from
// a bare profile URL.
function applyProfileQuery(opts?: { force?: boolean }) {
  applyingQuery = true
  try {
    const boards = publicBoards.value
    const queryTab = asProfileTab(route.query.tab)
    const queryBoard = boardIdFromQuery(route.query as Record<string, unknown>)

    if (queryTab === 'boards' && !boards.length) {
      tab.value = 'posts'
      activeBoardId.value = null
    } else if (queryTab && (queryTab !== 'boards' || boards.length)) {
      tab.value = queryTab
    } else if (!queryBootstrapped && !queryTab && featuredBoardId.value && boards.length) {
      tab.value = 'boards'
    }

    if (boards.length) {
      const preferred = queryBoard ?? (opts?.force ? null : activeBoardId.value)
      activeBoardId.value = preferred && boards.some((entry) => entry.board.id === preferred)
        ? preferred
        : featuredBoardId.value ?? boards[0]?.board.id ?? null
    } else {
      activeBoardId.value = null
    }
  } finally {
    applyingQuery = false
    // Wait for the snapshot to resolve so a featured board that arrives with
    // the async payload still becomes the default tab (not the empty first tick).
    if (data.value != null) queryBootstrapped = true
  }
  if (queryBootstrapped) syncProfileQuery()
}

watch(username, () => {
  queryBootstrapped = false
  tab.value = 'posts'
  activeBoardId.value = null
})

watch(publicBoards, (boards) => {
  if (tab.value === 'boards' && !boards.length) tab.value = 'posts'
  applyProfileQuery()
}, { immediate: true })

watch(() => [route.query.tab, route.query.board, route.query.boardId] as const, () => {
  if (syncingQuery) return
  applyProfileQuery({ force: true })
})

watch([tab, activeBoardId], () => {
  if (!queryBootstrapped || applyingQuery) return
  syncProfileQuery()
})

// --- live room --------------------------------------------------------------
const liveRoom = useProfileLiveRoom(() => profile.value?.id ?? null)
const {
  floatingEvents,
  remoteCursors,
  viewerCount,
  sendReaction,
  sendSticker,
  broadcastCursor
} = liveRoom

// The shared overlay's render contract (~/utils/liveCursor) keys people by `id`;
// the profile room's wire format has always called it `userId` and renaming that
// would stop deployed clients from rendering each other. So the adaptation lives
// here, at the boundary, rather than in either of the two things being joined.
const liveCursors = computed(() => remoteCursors.value.map((c) => ({ ...c, id: c.userId })))

/** The page's own chrome is not part of the profile: no reaction is dropped on the
 *  bar or beside the profile, and their right-click menus stay theirs. */
function inShellChrome(event: Event): boolean {
  const el = event.target instanceof Element ? event.target : null
  return !!el?.closest('[data-public-bar], [data-public-aside], .chrome-panel-stack')
}

function openPeopleProfile(handle: string) {
  void navigateTo(`/${encodeURIComponent(handle)}`)
}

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
// clicked. Drop coords are normalized against the page rect.
const menuOpen = ref(false)
const menuX = ref(0)
const menuY = ref(0)
const dropX = ref(0.5)
const dropY = ref(0.5)

function onPageContextMenu(event: MouseEvent) {
  if (!profile.value?.id || inShellChrome(event)) return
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

// --- share / SEO ------------------------------------------------------------
const publicUrl = computed(() => {
  const handle = profile.value?.username
  if (!handle) return ''
  if (tab.value === 'boards' && activeBoardId.value) {
    return publicProfileBoardsUrl(handle, activeBoardId.value)
  }
  return publicProfileUrl(handle)
})

async function copyProfileLink() {
  if (!publicUrl.value || !navigator?.clipboard) return
  await navigator.clipboard.writeText(publicUrl.value)
  notify({ level: 'success', title: t('account.profile.publicLinkCopied') })
}

// Message accompanying the link when sharing to WhatsApp/Telegram/… (context
// menu + hero share; the hero builds its own identical copy).
const shareText = computed(() => {
  const p = profile.value
  if (!p) return ''
  const name = p.display_name || p.username || ''
  return t('community.share.profileTitle', { name: p.username ? `${name} (@${p.username})` : name })
})

const title = computed(() => {
  if (!profile.value) return username.value ? `@${username.value}` : 'Profile'
  const name = profile.value.display_name || profile.value.username
  return `${name} (@${profile.value.username})`
})
const headerTitle = computed(() => {
  if (!profile.value) return username.value ? `@${username.value}` : 'Profile'
  return profile.value.display_name || `@${profile.value.username}`
})
const description = computed(() =>
  profile.value?.description || 'Follow this Nexow user public feed.'
)

// Resolved here, during setup: unhead evaluates the entry below in a later
// tick on the server, where runtime config (and the request) are out of reach
// and publicProfileUrl() falls back to a relative URL. A canonical link must be
// absolute, and must not carry ?tab= / ?board=.
const pageOrigin = publicShareOrigin() || useRequestURL().origin
const canonicalUrl = computed(() =>
  profile.value?.username ? `${pageOrigin}${publicProfilePath(profile.value.username)}` : null
)

useHead(() => ({
  title: title.value,
  meta: [
    { name: 'description', content: description.value },
    { property: 'og:title', content: title.value },
    { property: 'og:description', content: description.value },
    ...(publicUrl.value ? [{ property: 'og:url', content: publicUrl.value }] : []),
    ...(profile.value?.avatar_url ? [{ property: 'og:image', content: profile.value.avatar_url }] : []),
    // A handle that resolves to nothing is not a page worth indexing.
    ...(!profile.value && !profileLoading.value ? [{ name: 'robots', content: 'noindex' }] : [])
  ],
  link: canonicalUrl.value ? [{ rel: 'canonical', href: canonicalUrl.value }] : []
}))
</script>

<template>
  <!-- The live room spans the whole page: cursors and dropped reactions are placed
       as fractions of this element, the same box every other client measures. -->
  <div
    id="public-profile-page"
    class="relative"
    @pointermove="onPagePointerMove"
    @contextmenu="onPageContextMenu"
  >
    <!-- A public page: one bar (whose profile, the way back to the community, the
         way into the app), the profile, and who to look at next. Signed in or not,
         this stays a page — the live room below (cursors, reactions, who is here)
         only exists on it. -->
    <div class="flex h-dvh flex-col bg-default text-default">
    <ShellPublicBar :title="headerTitle" :back="{ to: '/community', label: t('community.feedDiscover.back') }" />
    <div class="flex min-h-0 flex-1">
    <div class="flex min-h-0 min-w-0 flex-1 flex-col">
      <!-- Medium widths have no context column: the people search rides the page. -->
      <div class="hidden shrink-0 border-b border-default bg-default/90 px-3 py-2 md:block xl:hidden">
        <div class="mx-auto w-full max-w-2xl">
          <CommunityPeopleQuickSearch />
        </div>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto">
        <div class="mx-auto w-full max-w-2xl pb-24">
          <AccountProfileSurface
            :username="username"
            :profile="profile"
            :snapshot="data"
            managed
            :loading="profileLoading"
            :tab="tab"
            :board-id="activeBoardId"
            @update:tab="tab = $event"
            @update:board-id="activeBoardId = $event"
          />
        </div>
      </div>

    </div>
      <!-- Find someone else, and who to follow next. -->
      <aside class="hidden shrink-0 flex-col border-l border-default xl:flex" data-public-aside>
        <div class="flex h-full w-80 flex-col gap-4 overflow-y-auto bg-default/60 py-4">
          <div class="px-3">
            <CommunityPeopleQuickSearch />
          </div>
          <CommunityJoinCard />
          <CommunityPeopleRail @open-profile="openPeopleProfile" />
        </div>
      </aside>
    </div>
    </div>

    <AccountProfileLiveReactions :events="floatingEvents" />
    <CollabLiveCursors :cursors="liveCursors" />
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
      :share-url="publicUrl"
      :share-text="shareText"
      @close="menuOpen = false"
      @reaction="onMenuReaction"
      @sticker="onMenuSticker"
      @copy-link="copyProfileLink"
    />

    <!-- Save-to-board picker: PostCard requests via useBoardPicker; must be
         mounted on this surface the same way Community / feed pages do. -->
    <CommunityBoardPickerModal />

    <AccountAuthModal />
  </div>
</template>
