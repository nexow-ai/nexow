<script setup lang="ts">
// THE post card — every surface renders posts through this one component so
// features can't drift between them:
//   - Community panel + public /community feed: variant="row", relative time,
//     follow button, interactions.
//   - Profile pages (/<username>, in-app profile tab): variant="card", absolute
//     time, owner controls (pin/delete) behind `editable`.
//   - Post permalink /p/<id>: variant="card", read-only (no `interactive`).
// Self-edit (1-hour window) follows the signed-in viewer, likes/reactions/
// comments come from the injected interactions store, and widget artifacts
// carry library/canvas imports with a jump back to the dashboard.
import { notify } from '~/utils/notify'
import { countryFlagEmoji } from '~/utils/profile/country'
import { profileAccentRingStyle } from '~/utils/profile/accent'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  PROFILE_REACTION_EMOJIS
} from '~/composables/account/useProfilePostInteractions'
import { scopedThemeVarsFromSnapshot } from '~/utils/appearance/scopedTheme'
import { saveToLibrary } from '~/widgets/db'
import { artifactVersionCount, libraryInputFromArtifact, parseWidgetArtifact, resolveActiveWidgetCode } from '~/utils/community/widgetArtifact'
import { useWidgetConnectionRows, type VenueRow } from '~/composables/widgets/useWidgetConnectionRows'
import { useVenueConnectorLink } from '~/composables/connections/useVenueConnectorLink'
import { useConnections } from '~/composables/connections/useConnections'
import { publicPostPath, publicPostUrl } from '~/utils/community/postUrl'
import type { ReportReason } from '~/composables/community/useCommunityReport'
import type { PostCardPost, ProfileFeedMedia, WidgetArtifact } from '~/types/profileFeed'
import type { Database } from '~/types/database.types'

const props = withDefaults(defineProps<{
  post: PostCardPost
  authorName: string
  authorUsername?: string | null
  authorAvatar?: string | null
  authorCountryCode?: string | null
  authorAccentColor?: string | null
  /** Author's profile-theme snapshot (untrusted jsonb) — themes this card only. */
  authorProfileTheme?: unknown
  /** card = standalone rounded card (profile surfaces); row = feed row. */
  variant?: 'card' | 'row'
  timeFormat?: 'absolute' | 'relative'
  /** Show likes/comments/reactions (needs the injected interactions store). */
  interactive?: boolean
  /** Owner feed management (pin/delete) — the parent owns the feed store. */
  editable?: boolean
  /** Community context: follow button for other authors. */
  showFollow?: boolean
  following?: boolean
}>(), {
  authorUsername: null,
  authorAvatar: null,
  authorCountryCode: null,
  authorAccentColor: null,
  variant: 'card',
  timeFormat: 'absolute',
  interactive: false,
  editable: false,
  showFollow: false,
  following: false
})

const emit = defineEmits<{
  delete: []
  pin: [pinned: boolean]
  follow: []
}>()

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const auth = useAuth()
const { openCommunityProfile } = useCommunity()
const { updatePostBody } = usePostEdit()
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)

const editing = ref(false)
const showComments = ref(false)
const reactionPickerOpen = ref(false)
const heartBursts = ref<Array<{ id: number, offset: string, delay: string, rotate: string }>>([])
let heartBurstSeq = 0

const showInteractions = computed(() => props.interactive && !!interactions)
const likedByViewer = computed(() => interactions?.isLiked(props.post.id) ?? false)
const reactionChips = computed(() => interactions?.topReactions(props.post.id) ?? [])
const draft = ref('')
const saving = ref(false)

const isSelf = computed(() => !!auth.userId.value && auth.userId.value === props.post.profile_id)
const isPinned = computed(() => !!props.post.pinned_at)
const wasEdited = computed(() => !!props.post.updated_at && props.post.updated_at !== props.post.created_at)

// Widget posts carry a (sanitized) artifact: live preview + import buttons.
// Import bumps the install counter and re-resolves the sanitized payload
// server-side; off-dashboard surfaces get a toast action to jump to the canvas.
const supabase = useSupabaseClient<Database>()
const { deployWidgetArtifact } = useDashboards()
const widgetArtifact = computed(() => props.post.kind === 'widget' ? parseWidgetArtifact(props.post.artifact) : null)
// Screens and workspaces are the marketplace's larger units; their attachment card
// owns its own preview + install actions (MarketplaceAssetPostAttachment).
const assetPostKind = computed<'screen' | 'workspace' | null>(() =>
  props.post.kind === 'screen' || props.post.kind === 'workspace' ? props.post.kind : null
)
const widgetVersionCount = computed(() => widgetArtifact.value ? artifactVersionCount(widgetArtifact.value) : 0)
const installCount = computed(() => props.post.install_count ?? 0)
const adding = ref(false)
const added = ref(false)
const deploying = ref(false)

// Data sources the widget references: static scan of the published code merged
// with whatever the live preview's runtime actually resolved (both keyed by the
// preview's `community:<postId>` widget id). Rendered as chips on the artifact
// header; venues the viewer hasn't connected are flagged so "why is this widget
// empty for me" is answered before (and after) importing it.
const { buildRows } = useWidgetConnectionRows()
const { openVenueConnector } = useVenueConnectorLink()
const { ensureLoaded: ensureConnectionsLoaded } = useConnections()
const connectorRows = computed(() =>
  widgetArtifact.value
    ? buildRows(
        `community:${props.post.id}`,
        resolveActiveWidgetCode(widgetArtifact.value) ?? '',
        widgetArtifact.value.connectors
      )
    : null
)
const connectorVenues = computed(() => connectorRows.value?.venues ?? [])
const customSource = computed(() => connectorRows.value?.custom ?? null)

/** Requires an account the viewer hasn't connected (keyless venues never do). */
function isMissingConnection(row: VenueRow): boolean {
  return !row.keyless && row.connections.length === 0
}
const missingVenues = computed(() => connectorVenues.value.filter(isMissingConnection))

// Connections live in IndexedDB — load them so the chips reflect this browser's
// real state even on surfaces (public feed) that never opened the dashboard.
onMounted(() => {
  if (widgetArtifact.value) void ensureConnectionsLoaded()
})

/** Away from the dashboard the imported widget is invisible — give the success
 *  toast a jump so "added" never feels like nothing happened. */
function openDashboardActions() {
  if (route.path === '/') return undefined
  return [{ label: t('community.artifact.openDashboard'), onClick: () => { void navigateTo('/') } }]
}

/** Success toast for an import. When the widget needs connections the viewer
 *  doesn't have, say so and lead with a "Connect" action — the widget still
 *  installs and renders, it just won't have live data until they connect. */
function notifyInstalled(title: string) {
  const missing = missingVenues.value
  const actions = [...(openDashboardActions() ?? [])]
  if (missing.length) {
    actions.unshift({
      label: t('community.artifact.connect'),
      onClick: () => openVenueConnector(missing[0]!.venueId)
    })
  }
  notify({
    level: 'success',
    title,
    description: missing.length
      ? t('community.artifact.missingConnections', { names: missing.map((v) => v.name).join(', ') })
      : undefined,
    // Give a notice that asks the user to act time to be read.
    duration: missing.length ? 8000 : undefined,
    actions: actions.length ? actions : undefined
  })
}

async function importArtifact(): Promise<WidgetArtifact | null> {
  try {
    const { data, error } = await supabase.rpc('community_widget_import', { p_post_id: props.post.id })
    if (!error) {
      props.post.install_count = installCount.value + 1
      const parsed = parseWidgetArtifact(data)
      if (parsed) return parsed
    }
  } catch {
    // Counter RPC unavailable — import the artifact already on screen.
  }
  return widgetArtifact.value
}

// Widget posts published since the marketplace-lineage migration carry the id of the
// asset version they announce. Installing through it is what stamps the local copy
// with its provenance, so editing and resharing continues the chain instead of
// forking a new one. Legacy posts have no asset and keep the original import path.
const { installFromMarketplace } = useAssetInstall()
const widgetAssetId = computed<string | null>(() => {
  const id = (props.post.artifact as { assetId?: unknown } | null)?.assetId
  return typeof id === 'string' && id ? id : null
})

async function addToLibrary() {
  if (!widgetArtifact.value || added.value || adding.value) return
  adding.value = true
  try {
    if (widgetAssetId.value) {
      if (!(await installFromMarketplace(widgetAssetId.value, 'library'))) throw new Error('unavailable')
      props.post.install_count = installCount.value + 1
    } else {
      const art = await importArtifact()
      if (!art) throw new Error('no artifact')
      await saveToLibrary(libraryInputFromArtifact(art))
    }
    added.value = true
    notifyInstalled(t('community.artifact.added'))
  } catch {
    notify({ level: 'error', title: t('community.artifact.addFailed') })
  } finally {
    adding.value = false
  }
}

async function addToCanvas() {
  if (!widgetArtifact.value || deploying.value) return
  deploying.value = true
  try {
    if (widgetAssetId.value) {
      if (!(await installFromMarketplace(widgetAssetId.value, 'canvas'))) throw new Error('unavailable')
      props.post.install_count = installCount.value + 1
    } else {
      const art = await importArtifact()
      if (!art) throw new Error('no artifact')
      await deployWidgetArtifact(libraryInputFromArtifact(art))
    }
    notifyInstalled(t('community.artifact.deployed'))
  } catch {
    notify({ level: 'error', title: t('community.artifact.deployFailed') })
  } finally {
    deploying.value = false
  }
}

const authorCountryEmoji = computed(() => countryFlagEmoji(props.authorCountryCode))
const authorAccentStyle = computed(() => profileAccentRingStyle(props.authorAccentColor))
// The card renders in its author's theme (viewer's light/dark half): scoped
// --ui-* vars on the root restyle every token utility inside.
const { activeKey } = useAppearance()
const cardThemeVars = computed(() => scopedThemeVarsFromSnapshot(props.authorProfileTheme, activeKey.value, { surface: 'profile' }))
const authorPath = computed(() => props.authorUsername ? `/${props.authorUsername}` : '')

async function openAuthorProfile() {
  await openCommunityProfile(props.authorUsername)
}

const rootClass = computed(() => {
  if (props.variant === 'row') {
    return ['border-b border-default px-3 py-3', cardThemeVars.value ? 'bg-default' : '']
  }
  return [
    'rounded-lg border bg-elevated/25 p-3',
    isPinned.value ? 'border-primary/40 bg-primary/5' : 'border-default'
  ]
})

// Compact relative time ("5m", "2h", "3d"), falling back to a date past a week.
function relativeTime(value: string): string {
  const then = Date.parse(value)
  if (Number.isNaN(then)) return ''
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (secs < 60) return t('community.time.now')
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(then).toLocaleDateString()
}

function formatTime(value: string): string {
  return props.timeFormat === 'relative' ? relativeTime(value) : new Date(value).toLocaleString()
}

// Overflow menu: copy the public /p/<id> permalink; report (non-owners) goes to
// the community_reports triage queue (signed-out viewers get the auth modal).
const { openAuth } = useAuthModal()
const { submitReport } = useCommunityReport()
const REPORT_REASONS: ReportReason[] = ['spam', 'harassment', 'illegal', 'sexual', 'other']

async function copyPostLink() {
  if (!navigator?.clipboard) return
  await navigator.clipboard.writeText(publicPostUrl(props.post.id))
  notify({ level: 'success', title: t('community.post.linkCopied') })
}

async function reportPost(reason: ReportReason) {
  if (!auth.userId.value) return openAuth('email')
  const { error } = await submitReport({ kind: 'post', postId: props.post.id }, reason)
  if (!error || error === 'duplicate') {
    notify({ level: 'success', title: t('community.report.sent') })
    return
  }
  if (error === 'notSignedIn') return openAuth('email')
  notify({ level: 'error', title: t('community.report.failed') })
}

const overflowMenu = computed(() => {
  const share = [{ label: t('community.post.copyLink'), icon: 'i-lucide-link', onSelect: copyPostLink }]
  if (isSelf.value) return [share]
  const report = [{
    label: t('community.report.post'),
    icon: 'i-lucide-flag',
    children: REPORT_REASONS.map((reason) => ({
      label: t(`community.report.reasons.${reason}`),
      onSelect: () => reportPost(reason)
    }))
  }]
  return [share, report]
})

function startEdit() {
  editing.value = true
  draft.value = props.post.body ?? ''
}

function cancelEdit() {
  editing.value = false
  draft.value = ''
}

async function saveEdit() {
  saving.value = true
  const { error } = await updatePostBody({
    id: props.post.id,
    createdAt: props.post.created_at,
    body: draft.value
  })
  saving.value = false
  if (error) {
    notify({ level: 'error', title: t(`community.post.editErrors.${error}`) })
    if (error === 'expired') editing.value = false
    return
  }
  props.post.body = draft.value.trim() || null
  editing.value = false
}

function mediaAlt(item: ProfileFeedMedia, index: number): string {
  return `${props.authorName} media ${index + 1}: ${item.media_type}`
}

// Route horizontal mouse/trackpad scrolling to the media carousel explicitly —
// sideways gestures (trackpad swipe, tilt wheel, shift+wheel) must slide the
// carousel on every surface instead of bubbling to an ancestor scroller or the
// browser's back/forward swipe. Deltas are accumulated into one-figure steps:
// scroll-snap re-snaps programmatic scrolls immediately, so pixel-wise
// `scrollLeft +=` from a snap point always springs back (a 120px tick can
// never escape a ~590px-wide figure). Stepping a full figure per gesture works
// with the snap instead of fighting it. Vertical wheel keeps scrolling the feed.
let wheelAccum = 0
let wheelCooldownUntil = 0

function onMediaWheel(event: WheelEvent) {
  const el = event.currentTarget as HTMLElement
  if (el.scrollWidth <= el.clientWidth) return
  const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY)
  const delta = horizontal ? event.deltaX : event.shiftKey ? event.deltaY : 0
  if (!delta) return
  const atStart = el.scrollLeft <= 0 && delta < 0
  const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 && delta > 0
  if (atStart || atEnd) {
    wheelAccum = 0
    return
  }
  event.preventDefault()
  event.stopPropagation()
  const now = Date.now()
  if (now < wheelCooldownUntil) return
  wheelAccum += delta
  if (Math.abs(wheelAccum) < 50) return
  stepCarousel(el, wheelAccum > 0 ? 1 : -1)
  wheelAccum = 0
  wheelCooldownUntil = now + 350
}

/** Scroll to the exact offset of the previous/next figure — a snap position,
 *  so the snap engine agrees with the target instead of springing back. */
function stepCarousel(el: HTMLElement, dir: 1 | -1) {
  const children = [...el.children] as HTMLElement[]
  if (!children.length) return
  const base = children[0]!.offsetLeft
  const offsets = children.map((child) => child.offsetLeft - base)
  let index = 0
  for (let i = 1; i < offsets.length; i++) {
    if (Math.abs(offsets[i]! - el.scrollLeft) < Math.abs(offsets[index]! - el.scrollLeft)) index = i
  }
  const target = offsets[Math.min(offsets.length - 1, Math.max(0, index + dir))]!
  el.scrollTo({ left: target, behavior: 'smooth' })
}

async function onLikeClick() {
  if (!interactions) return
  const willLike = !likedByViewer.value
  const { error } = await interactions.toggleLike(props.post)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.actions.likeFailed') })
    return
  }
  if (!willLike || error) return

  const burst = [
    { id: ++heartBurstSeq, offset: '-0.35rem', delay: '0ms', rotate: '-14deg' },
    { id: ++heartBurstSeq, offset: '0.15rem', delay: '45ms', rotate: '10deg' },
    { id: ++heartBurstSeq, offset: '0.55rem', delay: '85ms', rotate: '22deg' }
  ]
  const ids = new Set(burst.map((item) => item.id))
  heartBursts.value.push(...burst)
  window.setTimeout(() => {
    heartBursts.value = heartBursts.value.filter((item) => !ids.has(item.id))
  }, 900)
}

async function onReactionClick(emoji: string) {
  if (!interactions) return
  const { error } = await interactions.toggleReaction(props.post.id, emoji)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('account.profile.reactFailed') })
  }
}

function beforeCommentsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = '0'
  node.style.opacity = '0'
}

function commentsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = `${node.scrollHeight}px`
  node.style.opacity = '1'
}

function afterCommentsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = ''
}

function beforeCommentsLeave(el: Element) {
  const node = el as HTMLElement
  node.style.height = `${node.scrollHeight}px`
}

function commentsLeave(el: Element) {
  const node = el as HTMLElement
  node.style.height = '0'
  node.style.opacity = '0'
}
</script>

<template>
  <article :class="rootClass" :style="cardThemeVars">
    <div
      v-if="isPinned && variant === 'card'"
      class="mb-2 flex items-center gap-1 text-[11px] font-medium text-primary"
    >
      <UIcon name="i-lucide-pin" class="size-3" />
      <span>{{ $t('account.profile.feed.pinned') }}</span>
    </div>

    <div class="mb-2 flex items-start justify-between gap-2">
      <div class="flex min-w-0 items-center gap-1.5">
        <button
          v-if="authorPath"
          type="button"
          class="group/profile flex min-w-0 cursor-pointer items-center gap-2 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :aria-label="`Open ${authorName} profile`"
          @click="openAuthorProfile"
        >
          <span
            class="shrink-0 rounded-full"
            :style="authorAccentStyle"
          >
            <UAvatar
              :src="authorAvatar ?? undefined"
              :alt="authorName"
              size="sm"
              class="rounded-full"
            />
          </span>
          <span class="min-w-0">
            <span class="flex min-w-0 items-center gap-1">
              <span
                class="truncate text-sm font-medium text-highlighted group-hover/profile:underline"
              >
                {{ authorName }}
              </span>
              <span class="shrink-0 text-xs leading-none">{{ authorCountryEmoji }}</span>
            </span>
            <span
              v-if="authorUsername"
              class="flex min-w-0 items-center gap-1 text-[11px] text-dimmed"
            >
              <span
                v-if="authorAccentColor"
                class="size-2 shrink-0 rounded-full"
                :style="{ backgroundColor: authorAccentColor }"
              />
              <span class="group-hover/profile:text-muted group-hover/profile:underline">
                @{{ authorUsername }}
              </span>
            </span>
          </span>
        </button>
        <div
          v-else
          class="group/profile flex min-w-0 items-center gap-2 rounded-md"
        >
          <span
            class="shrink-0 rounded-full"
            :style="authorAccentStyle"
          >
            <UAvatar
              :src="authorAvatar ?? undefined"
              :alt="authorName"
              size="sm"
              class="rounded-full"
            />
          </span>
          <span class="min-w-0">
            <span class="flex min-w-0 items-center gap-1">
              <span class="truncate text-sm font-medium text-highlighted">
                {{ authorName }}
              </span>
              <span class="shrink-0 text-xs leading-none">{{ authorCountryEmoji }}</span>
            </span>
            <span
              v-if="authorUsername"
              class="flex min-w-0 items-center gap-1 text-[11px] text-dimmed"
            >
              <span
                v-if="authorAccentColor"
                class="size-2 shrink-0 rounded-full"
                :style="{ backgroundColor: authorAccentColor }"
              />
              <span>@{{ authorUsername }}</span>
            </span>
          </span>
        </div>
        <span v-if="authorUsername" class="shrink-0 text-[11px] text-dimmed">·</span>
        <NuxtLink :to="publicPostPath(post.id)" class="shrink-0 text-[11px] text-dimmed hover:text-muted hover:underline">
          {{ formatTime(post.created_at) }}
        </NuxtLink>
        <span v-if="wasEdited" class="shrink-0 text-[11px] italic text-dimmed">· {{ t('community.post.edited') }}</span>
      </div>
      <div class="flex shrink-0 items-center gap-0.5">
        <UButton
          v-if="showFollow && !isSelf"
          :label="following ? t('community.actions.following') : t('community.actions.follow')"
          :icon="following ? 'i-lucide-user-check' : 'i-lucide-user-plus'"
          :color="following ? 'neutral' : 'primary'"
          :variant="following ? 'subtle' : 'soft'"
          size="3xs"
          @click="emit('follow')"
        />
        <UButton
          v-if="editable"
          :icon="isPinned ? 'i-lucide-pin-off' : 'i-lucide-pin'"
          :color="isPinned ? 'primary' : 'neutral'"
          variant="ghost"
          size="3xs"
          square
          :aria-label="isPinned ? $t('account.profile.feed.unpin') : $t('account.profile.feed.pin')"
          @click="emit('pin', !isPinned)"
        />
        <CommunityPostEditButton
          v-if="isSelf"
          :created-at="post.created_at"
          @click="startEdit"
        />
        <UButton
          v-if="editable"
          icon="i-lucide-trash-2"
          color="error"
          variant="ghost"
          size="3xs"
          square
          :aria-label="$t('account.profile.feed.delete')"
          @click="emit('delete')"
        />
        <UDropdownMenu :items="overflowMenu" :content="{ align: 'end' }">
          <UButton
            icon="i-lucide-ellipsis"
            color="neutral"
            variant="ghost"
            size="3xs"
            square
            :aria-label="t('community.post.moreActions')"
          />
        </UDropdownMenu>
      </div>
    </div>

    <CommunityPostEditForm
      v-if="editing"
      v-model="draft"
      :saving="saving"
      @save="saveEdit"
      @cancel="cancelEdit"
    />
    <p v-else-if="post.body" class="whitespace-pre-wrap text-sm leading-6 text-default"><CommunityRichText :body="post.body" /></p>

    <div
      v-if="post.media.length"
      class="mt-3 flex snap-x gap-2 overflow-x-auto pb-1"
      :class="post.media.length === 1 ? '' : 'scroll-px-1'"
      @wheel="onMediaWheel"
    >
      <figure
        v-for="(item, index) in post.media"
        :key="item.id"
        class="min-w-full snap-start overflow-hidden rounded-lg border border-default bg-default"
        :class="post.media.length === 1 ? '' : 'sm:min-w-[82%]'"
      >
        <img
          v-if="item.media_type === 'image'"
          :src="item.url"
          :alt="mediaAlt(item, index)"
          class="max-h-[520px] w-full object-cover"
          loading="lazy"
        >
        <video
          v-else
          :src="item.url"
          class="max-h-[520px] w-full bg-black"
          controls
          playsinline
        />
      </figure>
    </div>

    <!-- Screen / workspace posts: the layout wireframe + install actions. Their
         artifact is a preview (no code), so there is nothing to sandbox here. -->
    <MarketplaceAssetPostAttachment
      v-if="assetPostKind"
      :kind="assetPostKind"
      :artifact="post.artifact"
      :install-count="installCount"
    />

    <div
      v-if="widgetArtifact"
      class="mt-3 overflow-hidden rounded-lg border border-default"
    >
      <div class="flex items-center gap-2 border-b border-default bg-elevated/40 px-2.5 py-2">
        <UIcon name="i-lucide-box" class="size-4 shrink-0 text-primary" />
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium text-highlighted">{{ widgetArtifact.title }}</p>
          <p class="text-[11px] text-dimmed">
            {{ t('community.artifact.widget') }} · {{ t('community.artifact.versions', { n: widgetVersionCount }) }}<template v-if="installCount"> · {{ t('community.artifact.installs', { n: installCount }) }}</template>
          </p>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <UButton
            icon="i-lucide-layout-dashboard"
            color="neutral"
            variant="ghost"
            size="3xs"
            :loading="deploying"
            :aria-label="t('community.artifact.addToCanvas')"
            :title="t('community.artifact.addToCanvas')"
            @click="addToCanvas"
          />
          <UButton
            :icon="added ? 'i-lucide-check' : 'i-lucide-plus'"
            :label="added ? t('community.artifact.addedShort') : t('community.artifact.add')"
            :color="added ? 'neutral' : 'primary'"
            :variant="added ? 'subtle' : 'soft'"
            size="3xs"
            :loading="adding"
            :disabled="added"
            @click="addToLibrary"
          />
        </div>
      </div>
      <div
        v-if="connectorVenues.length || customSource"
        class="flex flex-wrap items-center gap-1 border-b border-default bg-elevated/20 px-2.5 py-1.5"
        :aria-label="t('widget.connections.title')"
      >
        <button
          v-for="row in connectorVenues"
          :key="row.venueId"
          type="button"
          class="inline-flex max-w-full items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] transition-colors"
          :class="isMissingConnection(row)
            ? 'border-warning/40 bg-warning/10 text-warning hover:bg-warning/15'
            : 'border-default bg-elevated/40 text-muted hover:bg-elevated'"
          :title="isMissingConnection(row)
            ? t('community.artifact.connectorMissing', { name: row.name })
            : row.name"
          @click="openVenueConnector(row.venueId)"
        >
          <span
            class="flex size-3.5 shrink-0 items-center justify-center overflow-hidden rounded-sm"
            :class="row.venue?.logoUrl
              ? row.venue.logoFit === 'contain' ? 'bg-white' : 'bg-default'
              : 'bg-elevated'"
          >
            <img
              v-if="row.venue?.logoUrl"
              :src="row.venue.logoUrl"
              :alt="row.name"
              class="size-full"
              :class="row.venue.logoFit === 'cover' ? 'object-cover' : 'object-contain p-px'"
            >
            <span v-else class="text-[8px] font-semibold text-muted">{{ row.name.charAt(0) }}</span>
          </span>
          <span class="truncate">{{ row.name }}</span>
          <UIcon
            v-if="isMissingConnection(row)"
            name="i-lucide-triangle-alert"
            class="size-3 shrink-0"
          />
        </button>
        <span
          v-if="customSource"
          class="inline-flex max-w-full items-center gap-1 rounded-full border border-default bg-elevated/40 px-1.5 py-0.5 text-[11px] text-muted"
          :title="customSource.hosts.length ? customSource.hosts.join(', ') : t('widget.connections.customHint')"
        >
          <UIcon name="i-lucide-globe" class="size-3 shrink-0" />
          <span class="truncate">{{ t('widget.connections.custom') }}</span>
        </span>
      </div>
      <CommunityWidgetPreview
        :post-id="post.id"
        :artifact="widgetArtifact"
        class="h-[min(360px,52vh)]"
      />
    </div>

    <div v-if="showInteractions" class="mt-2 flex flex-wrap items-center gap-1 text-dimmed">
      <UButton
        :color="likedByViewer ? 'error' : 'neutral'"
        variant="ghost"
        size="xs"
        class="like-button relative overflow-visible"
        :class="{ 'is-liked': likedByViewer }"
        :aria-label="likedByViewer ? t('community.actions.unlike') : t('community.actions.like')"
        @click="onLikeClick"
      >
        <span class="heart-burst-layer" aria-hidden="true">
          <UIcon
            v-for="burst in heartBursts"
            :key="burst.id"
            name="i-lucide-heart"
            class="heart-burst size-3.5"
            :style="{ '--heart-offset': burst.offset, '--heart-rotate': burst.rotate, animationDelay: burst.delay }"
          />
        </span>
        <UIcon name="i-lucide-heart" class="like-heart size-4" />
      </UButton>
      <CommunityPostLikers :post-id="post.id" :count="post.like_count" />
      <UButton
        icon="i-lucide-message-circle"
        :color="showComments ? 'primary' : 'neutral'"
        variant="ghost"
        size="xs"
        :aria-label="t('account.profile.comment')"
        @click="showComments = !showComments"
      >
        <span class="text-xs tabular-nums">{{ post.comment_count }}</span>
      </UButton>
      <UPopover v-model:open="reactionPickerOpen" :content="{ side: 'top', align: 'start' }">
        <UButton
          icon="i-lucide-smile-plus"
          color="neutral"
          variant="ghost"
          size="xs"
          :aria-label="t('account.profile.react')"
        />
        <template #content>
          <div class="flex gap-0.5 p-1">
            <button
              v-for="emoji in PROFILE_REACTION_EMOJIS"
              :key="emoji"
              type="button"
              class="flex size-8 items-center justify-center rounded-md text-lg transition-colors hover:bg-elevated"
              :class="interactions?.hasViewerReaction(post.id, emoji) ? 'bg-primary/15 ring-1 ring-primary/30' : ''"
              :aria-label="t('account.profile.reactWith', { emoji })"
              @click="onReactionClick(emoji); reactionPickerOpen = false"
            >
              {{ emoji }}
            </button>
          </div>
        </template>
      </UPopover>
      <div v-if="reactionChips.length" class="ml-1 flex flex-wrap items-center gap-1">
        <button
          v-for="chip in reactionChips"
          :key="chip.emoji"
          type="button"
          class="inline-flex items-center gap-0.5 rounded-full border border-default bg-elevated/40 px-1.5 py-0.5 text-[11px] transition-colors hover:bg-elevated"
          :class="interactions?.hasViewerReaction(post.id, chip.emoji) ? 'border-primary/40 bg-primary/10' : ''"
          @click="onReactionClick(chip.emoji)"
        >
          <span>{{ chip.emoji }}</span>
          <span class="tabular-nums text-dimmed">{{ chip.count }}</span>
        </button>
      </div>
    </div>

    <Transition
      v-if="showInteractions"
      name="comments-panel"
      @before-enter="beforeCommentsEnter"
      @enter="commentsEnter"
      @after-enter="afterCommentsEnter"
      @before-leave="beforeCommentsLeave"
      @leave="commentsLeave"
    >
      <CommunityComments v-if="showComments" :post-id="post.id" class="comments-panel" />
    </Transition>
  </article>
</template>

<style scoped>
.like-button {
  transition: color 160ms ease, transform 160ms ease;
}

.like-button:active {
  transform: scale(0.92);
}

.like-button.is-liked .like-heart {
  animation: heart-pop 420ms cubic-bezier(0.2, 1.7, 0.36, 1);
  fill: currentColor;
}

.heart-burst-layer {
  pointer-events: none;
  position: absolute;
  inset: 0;
}

.heart-burst {
  position: absolute;
  left: 0.55rem;
  top: 0.35rem;
  color: var(--ui-error);
  fill: currentColor;
  opacity: 0;
  transform: translateY(0) scale(0.4) rotate(0deg);
  animation: heart-fly 820ms ease-out forwards;
}

.comments-panel {
  overflow: hidden;
}

.comments-panel-enter-active,
.comments-panel-leave-active {
  transition: height 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease, transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes heart-pop {
  0% {
    transform: scale(1);
  }
  42% {
    transform: scale(1.45) rotate(-8deg);
  }
  68% {
    transform: scale(0.88) rotate(5deg);
  }
  100% {
    transform: scale(1) rotate(0deg);
  }
}

@keyframes heart-fly {
  0% {
    opacity: 0;
    transform: translate(0, 0) scale(0.4) rotate(-12deg);
  }
  18% {
    opacity: 1;
  }
  100% {
    opacity: 0;
    transform: translate(var(--heart-offset), -2.25rem) scale(1.25) rotate(var(--heart-rotate));
  }
}
</style>
