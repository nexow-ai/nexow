<script setup lang="ts">
// Public post permalink — a full screen for whatever the post carries.
//
// The asset IS the page: a widget runs edge to edge (eager, the way a listing
// page runs it), photos and videos fill a dark stage with ←/→ across the set, a
// link plays or previews big, a screen/workspace shows its layout, and a text
// post becomes the typography. Everything AROUND the asset — author, caption,
// connector chips, reactions, the comment thread — is the PostCard in its
// `panel` variant: a right-hand column on desktop (collapsible), a bottom sheet
// on phones. One card instance on both, so Save / Fork in the top bar run
// through the card's own install path and purchase gate (defineExpose).
//
// Still SSR (like /<username>) so shares unfurl with OG tags.
import { PROFILE_PUBLIC_COLUMNS } from '~/account/profileColumns'
import type { PublicPostSnapshot } from '~/types/profileFeed'
import type { Database } from '~/types/database.types'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { publicPostUrl } from '~/utils/community/postUrl'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'
import { publishedDocsTree, readmeExcerpt } from '~/widgets/docsPublic'
import { parsePostLinkArtifact } from '~/utils/community/postLink'
import { parseAssetPreview } from '~/marketplace/assetTypes'
import { formatUsdc } from '~/marketplace/usdc'
import { compactCount } from '~/marketplace/cardStats'
import { notify } from '~/utils/notify'
import { mediaPosterUrl } from '~/utils/community/postVideoPoster'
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
/** Past hydration — gates client-only answers (isPhone) out of the SSR-matching render. */
const mounted = ref(false)

const postId = computed(() => String(route.params.id ?? ''))
// deep: the card mutates the post in place (like_count, an edited body, a new
// visibility) — the stage and the phone bar read the same object and must follow.
const postSnapshot = import.meta.server
  ? await useAsyncData(
      () => `public-post:${postId.value}`,
      () => $fetch<PublicPostSnapshot>(`/api/public-post/${postId.value}`),
      { watch: [postId], deep: true }
    )
  : useAsyncData(
      () => `public-post:${postId.value}`,
      () => $fetch<PublicPostSnapshot>(`/api/public-post/${postId.value}`),
      { lazy: true, watch: [postId], deep: true }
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
const interactions = useProfilePostInteractions(postIds)
provide(PROFILE_POST_INTERACTIONS_KEY, interactions)

// ---- Navigation -------------------------------------------------------------

const fromSurface = computed(() => {
  const from = String(route.query.from ?? '')
  return from === 'discover' || from === 'feed' ? from : null
})
// isPhone is a client-only answer (false on the server): read it after mount so
// the first client render matches the SSR one instead of failing hydration.
const showBack = computed(() => (mounted.value && isPhone.value) || !!fromSurface.value)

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

// ---- What the stage shows ---------------------------------------------------

const authorName = computed(() =>
  author.value?.display_name || author.value?.username || t('community.post.unnamed')
)
const authorPath = computed(() => author.value?.username ? `/${author.value.username}` : '')

const widgetArtifact = computed(() => post.value?.kind === 'widget' ? parseWidgetArtifact(post.value.artifact) : null)
const linkArtifact = computed(() => post.value?.kind === 'link' ? parsePostLinkArtifact(post.value.artifact) : null)
const assetKind = computed<'screen' | 'workspace' | null>(() =>
  post.value?.kind === 'screen' || post.value?.kind === 'workspace' ? post.value.kind : null
)
const assetPreview = computed(() => assetKind.value ? parseAssetPreview(assetKind.value, post.value?.artifact) : null)
const media = computed(() => post.value?.media ?? [])

type StageKind = 'widget' | 'media' | 'link' | 'asset' | 'text'
const stageKind = computed<StageKind>(() => {
  if (widgetArtifact.value) return 'widget'
  if (assetKind.value && assetPreview.value) return 'asset'
  if (media.value.length) return 'media'
  if (linkArtifact.value) return 'link'
  return 'text'
})

const kindIcon = computed(() => {
  switch (stageKind.value) {
    case 'widget': return 'i-lucide-box'
    case 'asset': return assetKind.value === 'workspace' ? 'i-lucide-layers' : 'i-lucide-layout-dashboard'
    case 'link': return 'i-lucide-link'
    case 'media':
      if (media.value.length > 1) return 'i-lucide-images'
      return media.value[0]?.media_type === 'image' ? 'i-lucide-image' : 'i-lucide-clapperboard'
    default: return 'i-lucide-message-square-quote'
  }
})

const kindLabel = computed(() => {
  switch (stageKind.value) {
    case 'widget': return t('community.postPage.kinds.widget')
    case 'asset': return t(`community.postPage.kinds.${assetKind.value ?? 'screen'}`)
    case 'link': return t('community.postPage.kinds.link')
    case 'media':
      if (media.value.length > 1) return `${t('community.postPage.kinds.gallery')} · ${media.value.length}`
      return t(`community.postPage.kinds.${media.value[0]?.media_type === 'image' ? 'photo' : 'video'}`)
    default: return t('community.postPage.kinds.text')
  }
})

/** A caption short enough to set as a headline rather than a paragraph. */
const shortText = computed(() => {
  const body = post.value?.body?.trim() ?? ''
  return body.length <= 60 && !body.includes('\n')
})

function firstLine(body: string | null | undefined): string {
  const line = body?.trim().split(/\n/)[0] ?? ''
  return line.length > 72 ? `${line.slice(0, 69)}…` : line
}

/** The asset's own name when it has one, else the caption's first line. */
const stageTitle = computed(() => {
  if (!post.value) return t('community.postPage.notFoundTitle')
  return widgetArtifact.value?.title
    || assetPreview.value?.title
    || linkArtifact.value?.title
    || firstLine(post.value.body)
    || authorName.value
})

// ---- The card (panel) and the actions it lends the top bar ----------------

interface PanelCardApi {
  saveWidget: () => void
  forkWidget: () => void
  locked: boolean
  priced: boolean
  priceUsdc: number
  adding: boolean
  added: boolean
  deploying: boolean
}
const card = ref<PanelCardApi | null>(null)
// The card also follows a purchase landing live; until it mounts, the server's
// stamp decides — a locked artifact has no code, so booting a sandbox for it
// would only flash "preview unavailable".
const widgetLocked = computed(() => card.value
  ? card.value.locked
  : (post.value?.artifact as { locked?: unknown } | null)?.locked === true)
const widgetPrice = computed(() => card.value?.priceUsdc ?? widgetArtifact.value?.priceUsdc ?? 0)

/** Desktop column. Open by default — the caption and thread are half the post. */
const panelOpen = ref(true)
/** Phone sheet. Closed by default — the asset gets the whole screen first. */
const sheetOpen = ref(false)

function openDetails() {
  if (isPhone.value) sheetOpen.value = true
  else panelOpen.value = true
}

// ---- Media stage --------------------------------------------------------------

const mediaIndex = ref(0)
const mediaScroller = useTemplateRef<HTMLElement>('mediaScroller')
let mediaScrollTimer: ReturnType<typeof setTimeout> | undefined

watch(postId, () => { mediaIndex.value = 0 })

function goToMedia(index: number) {
  const total = media.value.length
  if (!total) return
  const next = (index + total) % total
  mediaIndex.value = next
  const el = mediaScroller.value
  if (el) el.scrollTo({ left: next * el.clientWidth, behavior: 'smooth' })
}

/** Swipes settle the index once the snap lands, so dots and arrows agree with it. */
function onMediaScroll() {
  if (mediaScrollTimer) clearTimeout(mediaScrollTimer)
  mediaScrollTimer = setTimeout(() => {
    const el = mediaScroller.value
    if (!el) return
    mediaIndex.value = Math.round(el.scrollLeft / Math.max(1, el.clientWidth))
  }, 90)
}

// Only the slide on screen plays: a gallery of clips must not talk over itself.
const videoEls = new Map<number, HTMLVideoElement>()
function setVideoRef(index: number, el: unknown) {
  if (el instanceof HTMLVideoElement) videoEls.set(index, el)
  else videoEls.delete(index)
}
watch(mediaIndex, (index) => {
  for (const [i, video] of videoEls) if (i !== index) video.pause()
})

// ---- Full screen ------------------------------------------------------------

const stage = useTemplateRef<HTMLElement>('stage')
const canFullscreen = ref(false)
const isFullscreen = ref(false)

function syncFullscreen() {
  isFullscreen.value = !!document.fullscreenElement
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await stage.value?.requestFullscreen()
  } catch {
    // Refused (iframe policy, iOS) — the page is already as big as it gets.
  }
}

// ---- Keyboard -------------------------------------------------------------------

function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (target?.closest('input, textarea, [contenteditable="true"], [role="menu"], [role="dialog"]')) return
  if (event.key === 'Escape' && sheetOpen.value) {
    sheetOpen.value = false
    return
  }
  if (stageKind.value === 'media' && media.value.length > 1) {
    if (event.key === 'ArrowRight') goToMedia(mediaIndex.value + 1)
    else if (event.key === 'ArrowLeft') goToMedia(mediaIndex.value - 1)
  }
}

onMounted(() => {
  mounted.value = true
  canFullscreen.value = !!document.fullscreenEnabled
  document.addEventListener('fullscreenchange', syncFullscreen)
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', syncFullscreen)
  window.removeEventListener('keydown', onKeydown)
  if (mediaScrollTimer) clearTimeout(mediaScrollTimer)
})

// ---- Phone bar: like without opening the sheet ------------------------------

const liked = computed(() => !!post.value && interactions.isLiked(post.value.id))

async function toggleLike() {
  if (!post.value) return
  const { error } = await interactions.toggleLike(post.value)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.actions.likeFailed') })
  }
}

// ---- Theme + head -------------------------------------------------------------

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
  // A widget post with no caption: what the widget says about itself — its description,
  // then its README — so a search engine has more to read than the author's name.
  const widget = widgetArtifact.value
  const about = [widget?.description?.trim(), readmeExcerpt(widget ? publishedDocsTree(widget) : null, 220)]
    .filter(Boolean)
    .join(' — ')
  if (about) return about.length > 300 ? `${about.slice(0, 297)}…` : about
  return t('community.postPage.fallbackDescription', { name: authorName.value })
})
const ogImage = computed(() =>
  post.value?.media.find((m) => m.media_type === 'image')?.url
    ?? linkArtifact.value?.thumbnailUrl
    ?? author.value?.avatar_url
    ?? null
)

useHead(() => ({
  title: post.value && stageTitle.value !== authorName.value
    ? `${stageTitle.value} · ${title.value}`
    : title.value,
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
  <main class="flex h-dvh flex-col overflow-hidden bg-default text-default">
    <!-- Top bar: where you are (the asset + its author), what you can do with it. -->
    <header class="relative z-30 flex h-12 shrink-0 items-center gap-2 border-b border-default bg-default/95 px-2 backdrop-blur sm:px-3">
      <UButton
        v-if="showBack"
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="sm"
        square
        :aria-label="t('community.postPage.back')"
        @click="goBack"
      />
      <UTooltip v-else :text="t('community.publicPage.dashboard')">
        <UButton
          to="/"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="t('community.publicPage.dashboard')"
        >
          <UiNexowMarkIcon size="md" class="text-highlighted" />
        </UButton>
      </UTooltip>
      <div class="hidden h-5 w-px shrink-0 bg-(--ui-border) sm:block" />

      <div class="flex min-w-0 flex-1 items-center gap-2.5">
        <span
          v-if="post"
          class="hidden size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 ring-1 ring-primary/20 sm:flex"
        >
          <UIcon :name="kindIcon" class="size-4 text-primary" />
        </span>
        <div class="min-w-0">
          <h1 class="truncate text-sm font-semibold leading-5 text-highlighted">{{ stageTitle }}</h1>
          <p v-if="post" class="flex min-w-0 items-center gap-1 truncate text-[11px] leading-4 text-muted">
            <span class="shrink-0">{{ kindLabel }}</span>
            <span class="shrink-0 text-dimmed">·</span>
            <NuxtLink
              v-if="authorPath"
              :to="authorPath"
              class="truncate hover:text-highlighted hover:underline"
            >
              {{ t('community.postPage.byAuthor', { name: `@${author?.username}` }) }}
            </NuxtLink>
            <span v-else class="truncate">{{ t('community.postPage.byAuthor', { name: authorName }) }}</span>
          </p>
        </div>
      </div>

      <div class="flex shrink-0 items-center gap-1">
        <!-- Widget: Save / Fork, through the panel card's install path. -->
        <!-- Rendered from SSR on so the bar doesn't shift; live once the card mounts. -->
        <template v-if="post && stageKind === 'widget'">
          <UTooltip :text="t('community.artifact.addToCanvas')">
            <UButton
              icon="i-lucide-git-fork"
              color="neutral"
              variant="ghost"
              size="sm"
              :loading="card?.deploying"
              :disabled="!card"
              :aria-label="t('community.artifact.addToCanvas')"
              @click="card?.forkWidget()"
            >
              <span class="hidden sm:inline">{{ t('community.artifact.addToCanvas') }}</span>
            </UButton>
          </UTooltip>
          <UButton
            :icon="card?.added ? 'i-lucide-check' : widgetLocked ? 'i-lucide-lock' : 'i-lucide-bookmark'"
            :label="card?.added
              ? t('community.artifact.addedShort')
              : widgetLocked
                ? formatUsdc(widgetPrice)
                : t('community.artifact.add')"
            :color="card?.added ? 'neutral' : 'primary'"
            :variant="card?.added ? 'subtle' : 'solid'"
            size="sm"
            :loading="card?.adding"
            :disabled="!card || card.added"
            @click="card?.saveWidget()"
          />
        </template>

        <CommunityShareMenu
          v-if="post"
          :url="shareUrl"
          :text="description"
          :title="title"
          :copied-title="t('community.post.linkCopied')"
          color="neutral"
          variant="ghost"
        />
        <UTooltip
          v-if="post && canFullscreen && (stageKind === 'widget' || stageKind === 'media')"
          :text="isFullscreen ? t('community.postPage.exitFullscreen') : t('community.postPage.fullscreen')"
        >
          <UButton
            :icon="isFullscreen ? 'i-lucide-minimize' : 'i-lucide-maximize'"
            color="neutral"
            variant="ghost"
            size="sm"
            square
            class="hidden sm:inline-flex"
            :aria-label="isFullscreen ? t('community.postPage.exitFullscreen') : t('community.postPage.fullscreen')"
            @click="toggleFullscreen"
          />
        </UTooltip>
        <UTooltip
          v-if="post"
          :text="panelOpen ? t('community.postPage.hideDetails') : t('community.postPage.showDetails')"
        >
          <UButton
            :icon="panelOpen ? 'i-lucide-panel-right-close' : 'i-lucide-panel-right-open'"
            color="neutral"
            :variant="panelOpen ? 'ghost' : 'soft'"
            size="sm"
            square
            class="hidden md:inline-flex"
            :aria-label="panelOpen ? t('community.postPage.hideDetails') : t('community.postPage.showDetails')"
            :aria-pressed="panelOpen"
            @click="panelOpen = !panelOpen"
          />
        </UTooltip>

        <div class="mx-1 hidden h-5 w-px bg-(--ui-border) sm:block" />
        <UButton
          to="/community"
          :icon="COMMUNITY_ICON"
          color="neutral"
          variant="ghost"
          size="sm"
          class="hidden lg:inline-flex"
        >
          {{ t('community.publicPage.title') }}
        </UButton>
        <div class="hidden sm:block">
          <AccountProfileHeaderMenu v-if="auth.isAuthenticated.value" />
          <UButton
            v-else
            icon="i-lucide-user-plus"
            color="primary"
            variant="soft"
            size="sm"
            @click="openAuth('email')"
          >
            {{ t('account.profile.signUp') }}
          </UButton>
        </div>
      </div>
    </header>

    <div class="relative flex min-h-0 flex-1">
      <!-- ============================ STAGE ============================ -->
      <section
        ref="stage"
        class="post-stage relative min-h-0 min-w-0 flex-1 overflow-hidden"
        :class="stageKind === 'media' && post ? 'bg-black' : 'bg-default'"
      >
        <div v-if="postLoading" class="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
          <div class="flex size-11 items-center justify-center rounded-full border border-default bg-muted/40">
            <UiLoadingSkeleton />
          </div>
          <p class="text-sm font-medium text-muted">{{ t('community.navigation.openingPost') }}</p>
        </div>

        <div v-else-if="!post" class="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
          <div class="flex size-12 items-center justify-center rounded-full bg-muted">
            <UIcon name="i-lucide-message-circle-off" class="size-6 text-dimmed" />
          </div>
          <p class="text-base font-semibold text-highlighted">{{ t('community.postPage.notFoundTitle') }}</p>
          <p class="max-w-sm text-sm text-muted">{{ t('community.postPage.notFound') }}</p>
          <UButton to="/" color="primary" variant="soft" size="sm" class="mt-1">
            {{ t('community.postPage.openApp') }}
          </UButton>
        </div>

        <!-- Widget: the live program, edge to edge. -->
        <template v-else-if="stageKind === 'widget' && widgetArtifact">
          <div v-if="!widgetLocked" class="absolute inset-0">
            <CommunityWidgetPreview
              :post-id="post.id"
              :artifact="widgetArtifact"
              eager
              compact
              class="size-full"
            />
          </div>
          <!-- Locked listing: there is no code here to run (0104) — the pitch, over
               the widget's own still when the listing carries one. -->
          <div v-else class="absolute inset-0 flex items-center justify-center overflow-hidden p-6">
            <img
              v-if="widgetArtifact.thumbnail"
              :src="widgetArtifact.thumbnail"
              alt=""
              aria-hidden="true"
              class="absolute inset-0 size-full scale-110 object-cover opacity-50 blur-2xl"
            >
            <div class="absolute inset-0 bg-gradient-to-b from-default/40 via-default/70 to-default" />
            <div class="relative flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-default bg-default/85 px-6 py-7 text-center shadow-xl backdrop-blur">
              <span class="flex size-12 items-center justify-center rounded-full bg-primary/10 ring-1 ring-primary/25">
                <UIcon name="i-lucide-lock" class="size-6 text-primary" />
              </span>
              <p class="text-lg font-semibold text-highlighted">{{ widgetArtifact.title }}</p>
              <p class="flex items-center gap-1.5 text-sm font-semibold text-primary">
                <UiSolanaMark :size="14" />
                {{ formatUsdc(widgetPrice) }}
              </p>
              <p class="text-xs leading-5 text-muted">{{ t('marketplace.lockedPostHint') }}</p>
              <div class="mt-1 flex items-center gap-2">
                <UButton
                  :label="t('community.artifact.add')"
                  icon="i-lucide-bookmark"
                  color="neutral"
                  variant="soft"
                  size="sm"
                  @click="card?.saveWidget()"
                />
                <UButton
                  :label="t('community.artifact.addToCanvas')"
                  icon="i-lucide-git-fork"
                  color="primary"
                  size="sm"
                  @click="card?.forkWidget()"
                />
              </div>
            </div>
          </div>
        </template>

        <!-- Screen / workspace: the layout it installs, as big as the stage allows. -->
        <div v-else-if="stageKind === 'asset' && assetKind" class="post-stage-grid absolute inset-0 flex flex-col p-3 sm:p-6">
          <MarketplaceAssetPostAttachment
            :kind="assetKind"
            :artifact="post.artifact"
            :install-count="post.install_count"
            :seller="authorName"
            fill
            class="mx-auto !mt-0 w-full max-w-6xl bg-default shadow-xl"
          />
        </div>

        <!-- Photos / videos: shown whole on black, swipe or ←/→ across the set. -->
        <div v-else-if="stageKind === 'media'" class="absolute inset-0">
          <div
            ref="mediaScroller"
            class="post-stage-scroller flex h-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain"
            @scroll.passive="onMediaScroll"
          >
            <figure
              v-for="(item, index) in media"
              :key="item.id"
              class="flex h-full w-full shrink-0 snap-center items-center justify-center"
            >
              <img
                v-if="item.media_type === 'image'"
                :src="item.url"
                :alt="`${authorName} · ${index + 1}`"
                class="max-h-full max-w-full select-none object-contain"
                :loading="index === 0 ? 'eager' : 'lazy'"
                draggable="false"
              >
              <video
                v-else
                :ref="(el) => setVideoRef(index, el)"
                :src="item.url"
                :poster="mediaPosterUrl(item)"
                class="max-h-full max-w-full"
                controls
                playsinline
                :autoplay="index === 0"
                :muted="index === 0"
                loop
              />
            </figure>
          </div>
          <template v-if="media.length > 1">
            <button
              type="button"
              class="post-stage-nav left-3"
              :aria-label="t('community.mediaViewer.prev')"
              @click="goToMedia(mediaIndex - 1)"
            >
              <UIcon name="i-lucide-chevron-left" class="size-6" />
            </button>
            <button
              type="button"
              class="post-stage-nav right-3"
              :aria-label="t('community.mediaViewer.next')"
              @click="goToMedia(mediaIndex + 1)"
            >
              <UIcon name="i-lucide-chevron-right" class="size-6" />
            </button>
            <div class="pointer-events-none absolute inset-x-0 bottom-4 flex flex-col items-center gap-2">
              <span class="rounded-full bg-black/55 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-white backdrop-blur">
                {{ t('community.postPage.mediaPosition', { index: mediaIndex + 1, total: media.length }) }}
              </span>
              <div class="pointer-events-auto flex gap-1.5">
                <button
                  v-for="(item, index) in media"
                  :key="item.id"
                  type="button"
                  class="h-1.5 rounded-full transition-all"
                  :class="index === mediaIndex ? 'w-5 bg-white' : 'w-1.5 bg-white/40 hover:bg-white/70'"
                  :aria-label="t('community.postPage.mediaPosition', { index: index + 1, total: media.length })"
                  :aria-current="index === mediaIndex"
                  @click="goToMedia(index)"
                />
              </div>
            </div>
          </template>
        </div>

        <!-- Link: the source's card, big — plays in place when it's playable. -->
        <div v-else-if="stageKind === 'link' && linkArtifact" class="post-stage-grid absolute inset-0 overflow-y-auto">
          <div class="flex min-h-full items-center justify-center p-4 sm:p-10">
            <CommunityPostLinkCard :artifact="linkArtifact" stage class="w-full max-w-3xl bg-default shadow-xl" />
          </div>
        </div>

        <!-- Text: the words are the asset. -->
        <div v-else class="post-stage-grid absolute inset-0 overflow-y-auto">
          <!-- A one-liner ("GN 🌙") reads as a poster, centred; a long post reads as prose. -->
          <div
            class="mx-auto flex min-h-full max-w-3xl flex-col justify-center gap-6 px-6 py-12 sm:px-10"
            :class="shortText ? 'items-center text-center' : ''"
          >
            <UIcon name="i-lucide-quote" class="size-8 text-primary/60" />
            <p
              class="whitespace-pre-wrap break-words font-medium tracking-tight text-highlighted"
              :class="(post.body?.length ?? 0) > 280
                ? 'text-lg leading-8 sm:text-xl sm:leading-9'
                : shortText
                  ? 'text-4xl leading-tight sm:text-6xl sm:leading-tight'
                  : 'text-2xl leading-snug sm:text-3xl sm:leading-tight'"
            ><CommunityRichText :body="post.body ?? ''" /></p>
            <NuxtLink
              v-if="authorPath"
              :to="authorPath"
              class="flex w-fit items-center gap-2.5 rounded-full py-1 pr-3 text-sm text-muted hover:text-highlighted"
            >
              <UAvatar :src="author?.avatar_url ?? undefined" :alt="authorName" size="sm" />
              <span class="font-medium">{{ authorName }}</span>
              <span class="text-dimmed">@{{ author?.username }}</span>
            </NuxtLink>
            <div v-else class="flex items-center gap-2.5 text-sm text-muted">
              <UAvatar :src="author?.avatar_url ?? undefined" :alt="authorName" size="sm" />
              <span class="font-medium">{{ authorName }}</span>
            </div>
          </div>
        </div>
      </section>

      <!-- Phone sheet backdrop. -->
      <Transition
        enter-active-class="transition-opacity duration-200"
        leave-active-class="transition-opacity duration-200"
        enter-from-class="opacity-0"
        leave-to-class="opacity-0"
      >
        <div
          v-if="sheetOpen"
          class="fixed inset-0 z-40 bg-black/50 md:hidden"
          aria-hidden="true"
          @click="sheetOpen = false"
        />
      </Transition>

      <!-- ============================ DETAILS ============================
           Desktop: a column beside the stage (collapsible). Phone: a bottom sheet.
           Always mounted (display/transform only) — the top bar's Save / Fork call
           into this card. -->
      <aside
        v-if="post"
        class="post-details flex-col bg-default max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-50 max-md:flex max-md:max-h-[82dvh] max-md:rounded-t-2xl max-md:border-t max-md:border-default max-md:shadow-2xl md:w-[clamp(320px,30vw,400px)] md:shrink-0 md:border-l md:border-default"
        :class="[
          panelOpen ? 'md:flex' : 'md:hidden',
          sheetOpen ? 'max-md:translate-y-0' : 'max-md:translate-y-[calc(100%+2rem)]'
        ]"
        :inert="mounted && isPhone && !sheetOpen ? true : undefined"
        :aria-label="t('community.postPage.details')"
      >
        <div class="flex shrink-0 items-center justify-between gap-2 px-4 pb-1 pt-2 md:hidden">
          <span class="mx-auto h-1 w-10 rounded-full bg-(--ui-border-accented)" aria-hidden="true" />
        </div>
        <div class="flex shrink-0 items-center justify-between gap-2 border-b border-default px-4 py-2 md:hidden">
          <p class="text-sm font-semibold text-highlighted">{{ t('community.postPage.details') }}</p>
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('community.postFocus.close')"
            @click="sheetOpen = false"
          />
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <CommunityPostCard
            ref="card"
            :key="post.id"
            :post="post"
            :author-name="authorName"
            :author-username="author?.username"
            :author-avatar="author?.avatar_url"
            :author-country-code="author?.show_country_on_posts ? author?.country_code : null"
            :author-accent-color="author?.show_accent_on_posts ? author?.accent_color : null"
            :author-profile-theme="author?.profile_theme"
            variant="panel"
            :hide-body="stageKind === 'text'"
            time-format="relative"
            interactive
            @delete="void navigateTo('/community')"
          />
        </div>

        <div class="flex shrink-0 flex-wrap items-center gap-2 border-t border-default px-4 py-3">
          <UButton
            v-if="authorPath"
            :to="authorPath"
            icon="i-lucide-user"
            color="neutral"
            variant="subtle"
            size="xs"
            class="min-w-0"
          >
            <span class="truncate">{{ t('community.postPage.viewProfile', { name: authorName }) }}</span>
          </UButton>
          <UButton to="/" icon="i-lucide-layout-dashboard" color="primary" variant="soft" size="xs" class="ml-auto">
            {{ t('community.postPage.openApp') }}
          </UButton>
          <UButton
            v-if="!auth.isAuthenticated.value"
            icon="i-lucide-user-plus"
            color="primary"
            size="xs"
            class="sm:hidden"
            @click="openAuth('email')"
          >
            {{ t('account.profile.signUp') }}
          </UButton>
        </div>
      </aside>
    </div>

    <!-- Phone: who posted it + the quick reactions; tap to open the sheet. -->
    <div
      v-if="post"
      class="flex h-14 shrink-0 items-center gap-1 border-t border-default bg-default px-2 pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <button
        type="button"
        class="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1 text-left hover:bg-elevated/50"
        :aria-label="t('community.postPage.showDetails')"
        @click="openDetails"
      >
        <UAvatar :src="author?.avatar_url ?? undefined" :alt="authorName" size="sm" class="shrink-0" />
        <span class="min-w-0">
          <span class="block truncate text-xs font-semibold text-highlighted">{{ authorName }}</span>
          <span class="block truncate text-[11px] text-muted">
            {{ stageKind === 'text' ? (author?.username ? `@${author.username}` : kindLabel) : (firstLine(post.body) || kindLabel) }}
          </span>
        </span>
      </button>
      <button
        type="button"
        class="post-bar-action"
        :class="{ 'text-error': liked }"
        :aria-label="liked ? t('community.actions.unlike') : t('community.actions.like')"
        :aria-pressed="liked"
        @click="toggleLike"
      >
        <UIcon name="i-lucide-heart" class="size-5" :class="{ 'fill-current': liked }" />
        <span class="tabular-nums">{{ compactCount(post.like_count) }}</span>
      </button>
      <button
        type="button"
        class="post-bar-action"
        :aria-label="t('account.profile.comment')"
        @click="openDetails"
      >
        <UIcon name="i-lucide-message-circle" class="size-5" />
        <span class="tabular-nums">{{ compactCount(post.comment_count) }}</span>
      </button>
    </div>

    <AccountAuthModal />
  </main>
</template>

<style scoped>
.post-details {
  transition: transform 300ms cubic-bezier(0.22, 1, 0.36, 1);
}

/* A quiet dot grid behind the stages that don't fill it edge to edge, so the
   asset reads as an object placed on a surface rather than floating in a void. */
.post-stage-grid {
  background-color: color-mix(in oklch, var(--ui-bg-muted) 55%, var(--ui-bg));
  background-image: radial-gradient(color-mix(in oklch, var(--ui-text-dimmed) 28%, transparent) 1px, transparent 1px);
  background-size: 22px 22px;
}

.post-stage-scroller {
  scrollbar-width: none;
}

.post-stage-scroller::-webkit-scrollbar {
  display: none;
}

.post-stage-nav {
  position: absolute;
  top: 50%;
  z-index: 10;
  display: flex;
  width: 2.75rem;
  height: 2.75rem;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  color: white;
  background: rgb(0 0 0 / 0.45);
  backdrop-filter: blur(6px);
  transform: translateY(-50%);
  transition: background-color 150ms ease, transform 150ms ease;
}

.post-stage-nav:hover {
  background: rgb(0 0 0 / 0.7);
}

.post-stage-nav:active {
  transform: translateY(-50%) scale(0.94);
}

.post-bar-action {
  display: flex;
  height: 2.5rem;
  min-width: 2.75rem;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  border-radius: 0.5rem;
  padding: 0 0.5rem;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--ui-text-muted);
}

.post-bar-action:hover {
  background: color-mix(in oklch, var(--ui-bg-elevated) 50%, transparent);
}

@media (prefers-reduced-motion: reduce) {
  .post-details,
  .post-stage-nav {
    transition: none;
  }
}
</style>
