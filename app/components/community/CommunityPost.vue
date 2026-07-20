<script setup lang="ts">
// A single post card in the aggregated Community feed. Like + follow are
// interactive (emitted up so the panel can gate on auth); comments show a count
// and are wired to open the thread in Phase 3. Author links to /<username>.
import { notify } from '~/utils/notify'
import { saveToLibrary } from '~/widgets/db'
import { countryFlagEmoji } from '~/utils/profile/country'
import { profileAccentRingStyle } from '~/utils/profile/accent'
import { scopedThemeVarsFromSnapshot } from '~/utils/appearance/scopedTheme'
import type { CommunityFeedItem, ProfileFeedMedia, WidgetArtifact } from '~/types/profileFeed'
import type { Database } from '~/types/database.types'
import { artifactVersionCount, libraryInputFromArtifact, parseWidgetArtifact } from '~/utils/community/widgetArtifact'
import { publicPostPath, publicPostUrl } from '~/utils/community/postUrl'
import type { ReportReason } from '~/composables/community/useCommunityReport'

const props = defineProps<{ post: CommunityFeedItem; viewerId: string | null }>()
const emit = defineEmits<{
  (e: 'like', post: CommunityFeedItem): void
  (e: 'follow', post: CommunityFeedItem): void
}>()

const { t } = useI18n({ useScope: 'global' })

// Comment thread expands inline; loading it is public, so no auth gate to open.
const showComments = ref(false)

// Marketplace artifact: import the attached widget to this device's library or
// straight onto the canvas. Local writes — no auth needed. The feed carries a
// sanitized artifact (active version's code only, no prompts/history); importing
// through community_widget_import re-fetches that same sanitized payload and bumps
// the post's install counter server-side.
const supabase = useSupabaseClient<Database>()
const { deployWidgetArtifact } = useDashboards()
const adding = ref(false)
const added = ref(false)
const deploying = ref(false)

const widgetVersionCount = computed(() =>
  props.post.artifact ? artifactVersionCount(props.post.artifact) : 0
)
const installCount = computed(() => props.post.install_count ?? 0)

/** Record the install (counter bump) and resolve the sanitized artifact to import.
 *  The feed already carries the same sanitized (active-only) artifact, so a down
 *  counter RPC never blocks the import — we just fall back to what's on screen. */
async function importArtifact(): Promise<WidgetArtifact | null> {
  try {
    const { data, error } = await supabase.rpc('community_widget_import', { p_post_id: props.post.id })
    if (!error) {
      props.post.install_count = installCount.value + 1
      const parsed = parseWidgetArtifact(data)
      if (parsed) return parsed
    }
  } catch {
    // Counter RPC unavailable — import the artifact already loaded in the feed.
  }
  return props.post.artifact
}

async function addToLibrary() {
  if (!props.post.artifact || added.value || adding.value) return
  adding.value = true
  try {
    const art = await importArtifact()
    if (!art) throw new Error('no artifact')
    await saveToLibrary(libraryInputFromArtifact(art))
    added.value = true
    notify({ level: 'success', title: t('community.artifact.added') })
  } catch {
    notify({ level: 'error', title: t('community.artifact.addFailed') })
  } finally {
    adding.value = false
  }
}

async function addToCanvas() {
  if (!props.post.artifact || deploying.value) return
  deploying.value = true
  try {
    const art = await importArtifact()
    if (!art) throw new Error('no artifact')
    await deployWidgetArtifact(libraryInputFromArtifact(art))
    notify({ level: 'success', title: t('community.artifact.deployed') })
  } catch {
    notify({ level: 'error', title: t('community.artifact.deployFailed') })
  } finally {
    deploying.value = false
  }
}

const authorName = computed(() =>
  props.post.author_display_name || props.post.author_username || t('community.post.unnamed')
)
const authorCountryEmoji = computed(() => countryFlagEmoji(props.post.author_country_code))
const authorAccentStyle = computed(() => profileAccentRingStyle(props.post.author_accent_color))
// The card renders in its author's profile theme (viewer's light/dark half):
// scoped --ui-* vars restyle the token utilities inside this article only. The
// bg-default paint is conditional so unthemed rows keep the panel's background.
const { activeKey } = useAppearance()
const cardThemeVars = computed(() => scopedThemeVarsFromSnapshot(props.post.author_profile_theme, activeKey.value, { surface: 'profile' }))
const profilePath = computed(() =>
  props.post.author_username ? `/${props.post.author_username}` : ''
)
const isSelf = computed(() => !!props.viewerId && props.post.profile_id === props.viewerId)
const wasEdited = computed(() => !!props.post.updated_at && props.post.updated_at !== props.post.created_at)

// Overflow menu: copy the public /p/<id> permalink; report goes to the
// community_reports triage queue (signed-out viewers get the auth modal, same
// gate as like/follow).
const { submitReport } = useCommunityReport()
const { openAuth } = useAuthModal()
const REPORT_REASONS: ReportReason[] = ['spam', 'harassment', 'illegal', 'sexual', 'other']

async function copyPostLink() {
  if (!navigator?.clipboard) return
  await navigator.clipboard.writeText(publicPostUrl(props.post.id))
  notify({ level: 'success', title: t('community.post.linkCopied') })
}

async function reportPost(reason: ReportReason) {
  if (!props.viewerId) return openAuth('email')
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
const heartBursts = ref<Array<{ id: number, offset: string, delay: string, rotate: string }>>([])
let heartBurstSeq = 0

const editing = ref(false)
const editDraft = ref('')
const saving = ref(false)
const { updatePostBody } = usePostEdit()

function startEdit() {
  editDraft.value = props.post.body ?? ''
  editing.value = true
}

function cancelEdit() {
  editing.value = false
  editDraft.value = ''
}

async function saveEdit() {
  saving.value = true
  const { error } = await updatePostBody({
    id: props.post.id,
    createdAt: props.post.created_at,
    body: editDraft.value
  })
  saving.value = false
  if (error) {
    notify({ level: 'error', title: t(`community.post.editErrors.${error}`) })
    if (error === 'expired') editing.value = false
    return
  }
  props.post.body = editDraft.value.trim() || null
  editing.value = false
}

function mediaAlt(item: ProfileFeedMedia, index: number): string {
  return `${authorName.value} media ${index + 1}: ${item.media_type}`
}

function onLikeClick() {
  const willLike = !props.post.liked_by_viewer
  emit('like', props.post)
  if (!willLike) return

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

function beforeCommentsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = '0'
  node.style.opacity = '0'
  node.style.transform = 'translateY(-6px)'
}

function commentsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = `${node.scrollHeight}px`
  node.style.opacity = '1'
  node.style.transform = 'translateY(0)'
}

function afterCommentsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = 'auto'
}

function beforeCommentsLeave(el: Element) {
  const node = el as HTMLElement
  node.style.height = `${node.scrollHeight}px`
  node.style.opacity = '1'
  node.style.transform = 'translateY(0)'
}

function commentsLeave(el: Element) {
  const node = el as HTMLElement
  requestAnimationFrame(() => {
    node.style.height = '0'
    node.style.opacity = '0'
    node.style.transform = 'translateY(-6px)'
  })
}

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
</script>

<template>
  <article
    class="border-b border-default px-3 py-3"
    :class="cardThemeVars ? 'bg-default' : ''"
    :style="cardThemeVars"
  >
    <div class="mb-2 flex items-center gap-2">
      <NuxtLink
        v-if="profilePath"
        :to="profilePath"
        class="group/profile flex min-w-0 flex-1 items-center gap-2 rounded-md"
      >
        <span class="shrink-0 rounded-full" :style="authorAccentStyle">
          <UAvatar :src="post.author_avatar_url ?? undefined" :alt="authorName" size="sm" />
        </span>
        <div class="min-w-0 flex-1">
          <span class="flex min-w-0 items-center gap-1 truncate text-sm font-medium text-highlighted">
            <span class="truncate group-hover/profile:underline">{{ authorName }}</span>
            <span class="shrink-0 text-xs leading-none">{{ authorCountryEmoji }}</span>
          </span>
          <span class="flex min-w-0 items-center gap-1 truncate text-[11px] text-dimmed">
            <span
              v-if="post.author_accent_color"
              class="size-2 shrink-0 rounded-full"
              :style="{ backgroundColor: post.author_accent_color }"
            />
            <span v-if="post.author_username" class="group-hover/profile:text-muted group-hover/profile:underline">
              @{{ post.author_username }}
            </span>
            <span v-if="post.author_username">·</span>
            <!-- Programmatic nav: this row sits inside the author link, and
                 anchors can't nest. -->
            <span
              class="hover:text-muted hover:underline"
              role="link"
              tabindex="0"
              @click.stop.prevent="navigateTo(publicPostPath(post.id))"
              @keydown.enter.stop.prevent="navigateTo(publicPostPath(post.id))"
            >
              {{ relativeTime(post.created_at) }}
            </span>
            <span v-if="wasEdited" class="shrink-0 italic">· {{ t('community.post.edited') }}</span>
          </span>
        </div>
      </NuxtLink>
      <div v-else class="flex min-w-0 flex-1 items-center gap-2">
        <UAvatar
          :src="post.author_avatar_url ?? undefined"
          :alt="authorName"
          size="sm"
          class="shrink-0 rounded-full"
          :style="authorAccentStyle"
        />
        <div class="min-w-0 flex-1">
          <span class="flex min-w-0 items-center gap-1 truncate text-sm font-medium text-highlighted">
            <span class="truncate">{{ authorName }}</span>
            <span class="shrink-0 text-xs leading-none">{{ authorCountryEmoji }}</span>
          </span>
          <p class="flex min-w-0 items-center gap-1 truncate text-[11px] text-dimmed">
            <span
              v-if="post.author_accent_color"
              class="size-2 shrink-0 rounded-full"
              :style="{ backgroundColor: post.author_accent_color }"
            />
            <span v-if="post.author_username">@{{ post.author_username }}</span>
            <span v-if="post.author_username">·</span>
            <NuxtLink :to="publicPostPath(post.id)" class="hover:text-muted hover:underline">
              {{ relativeTime(post.created_at) }}
            </NuxtLink>
            <span v-if="wasEdited" class="shrink-0 italic">· {{ t('community.post.edited') }}</span>
          </p>
        </div>
      </div>
      <UButton
        v-if="!isSelf"
        :label="post.following_author ? t('community.actions.following') : t('community.actions.follow')"
        :icon="post.following_author ? 'i-lucide-user-check' : 'i-lucide-user-plus'"
        :color="post.following_author ? 'neutral' : 'primary'"
        :variant="post.following_author ? 'subtle' : 'soft'"
        size="3xs"
        @click="emit('follow', post)"
      />
      <CommunityPostEditButton v-if="isSelf" :created-at="post.created_at" @click="startEdit" />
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

    <CommunityPostEditForm
      v-if="editing"
      v-model="editDraft"
      :saving="saving"
      @save="saveEdit"
      @cancel="cancelEdit"
    />
    <p v-else-if="post.body" class="whitespace-pre-wrap text-sm leading-6 text-default"><CommunityRichText :body="post.body" /></p>

    <div v-if="post.media.length" class="mt-2.5 flex snap-x gap-2 overflow-x-auto pb-1">
      <figure
        v-for="(item, index) in post.media"
        :key="item.id"
        class="min-w-full snap-start overflow-hidden rounded-lg border border-default bg-default"
        :class="post.media.length === 1 ? '' : 'sm:min-w-[85%]'"
      >
        <img
          v-if="item.media_type === 'image'"
          :src="item.url"
          :alt="mediaAlt(item, index)"
          class="max-h-[420px] w-full object-cover"
          loading="lazy"
        >
        <video v-else :src="item.url" class="max-h-[420px] w-full bg-black" controls playsinline />
      </figure>
    </div>

    <div
      v-if="post.kind === 'widget' && post.artifact"
      class="mt-2.5 overflow-hidden rounded-lg border border-default"
    >
      <div class="flex items-center gap-2 border-b border-default bg-elevated/40 px-2.5 py-2">
        <UIcon name="i-lucide-box" class="size-4 shrink-0 text-primary" />
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium text-highlighted">{{ post.artifact.title }}</p>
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
      <CommunityWidgetPreview
        :post-id="post.id"
        :artifact="post.artifact"
        class="h-[min(360px,52vh)]"
      />
    </div>

    <div class="mt-2 flex items-center gap-1 text-dimmed">
      <UButton
        :color="post.liked_by_viewer ? 'error' : 'neutral'"
        variant="ghost"
        size="xs"
        class="like-button relative overflow-visible"
        :class="{ 'is-liked': post.liked_by_viewer }"
        :aria-label="post.liked_by_viewer ? t('community.actions.unlike') : t('community.actions.like')"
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
        :aria-label="t('community.post.comments')"
        @click="showComments = !showComments"
      >
        <span class="text-xs tabular-nums">{{ post.comment_count }}</span>
      </UButton>
    </div>

    <Transition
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
