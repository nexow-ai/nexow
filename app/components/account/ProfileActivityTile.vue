<script setup lang="ts">
// A single tile in the public-profile "Community" mosaic. Renders one activity —
// a post the profile shared, a comment they wrote, or a post they liked — with a
// snapshot of the target post so it reads standalone. The actor (avatar + name in
// the header) is always the profile being viewed; the target post's author is
// linked out when it's someone else's post.
import { countryFlagEmoji } from '~/utils/profile/country'
import { profileAccentRingStyle } from '~/utils/profile/accent'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  type InteractionPost
} from '~/composables/account/useProfilePostInteractions'
import { scopedThemeVarsFromSnapshot } from '~/utils/appearance/scopedTheme'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'
import { linkArtifactDomain, parsePostLinkArtifact } from '~/utils/community/postLink'
import { POST_VISIBILITIES, POST_VISIBILITY_ICONS, asPostVisibility, type PostVisibility } from '~/utils/community/postVisibility'
import { notify } from '~/utils/notify'
import type { Database } from '~/types/database.types'
import type { ProfileActivityItem, ProfileFeedMedia } from '~/types/profileFeed'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'

const props = withDefaults(defineProps<{
  item: ProfileActivityItem
  ownerName: string
  ownerUsername?: string | null
  ownerAvatar?: string | null
  ownerAccentColor?: string | null
  interactive?: boolean
  /** Owner surface (the You tab): offer deleting the headline post. Only
   *  meaningful on 'post' tiles — the post is the owner's own there. */
  removable?: boolean
}>(), {
  ownerUsername: null,
  ownerAvatar: null,
  ownerAccentColor: null,
  interactive: false,
  removable: false
})

const emit = defineEmits<{ delete: [] }>()

const { t } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('community.time.now'))
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)

const showComments = ref(false)

const showInteractions = computed(() => props.interactive && !!interactions)

// The shared reaction bar mutates its post's like_count in place — this
// adapter forwards those writes onto the activity item.
const interactionPost = computed<InteractionPost>(() => {
  const item = props.item
  return {
    get id() { return item.post_id },
    get like_count() { return item.like_count },
    set like_count(value: number) { item.like_count = value }
  }
})

const ownerAccentStyle = computed(() => profileAccentRingStyle(props.ownerAccentColor))
const ownerPath = computed(() => props.ownerUsername ? `/${props.ownerUsername}` : '')
const authorAccentStyle = computed(() => profileAccentRingStyle(props.item.author_accent_color))
const authorCountryEmoji = computed(() => countryFlagEmoji(props.item.author_country_code))
// Tile renders in the target post author's profile theme (viewer's mode half).
const { activeKey } = useAppearance()
const tileThemeVars = computed(() => scopedThemeVarsFromSnapshot(props.item.author_profile_theme, activeKey.value, { surface: 'profile' }))

const authorName = computed(() =>
  props.item.author_display_name || props.item.author_username || t('account.profile.community.someone')
)
const authorPath = computed(() =>
  props.item.author_username ? `/${props.item.author_username}` : ''
)

const cover = computed<ProfileFeedMedia | null>(() => props.item.media[0] ?? null)
const extraMedia = computed(() => Math.max(0, props.item.media.length - 1))
const isWidget = computed(() => props.item.post_kind === 'widget')
// Shared-widget posts carry their (sanitized) artifact: headline tiles render a
// live preview, quoted tiles open one in a popup. Null when the artifact is
// missing or unparsable — the plain "Widget" chip stays as the fallback.
const widgetArtifact = computed(() => isWidget.value ? parseWidgetArtifact(props.item.post_artifact) : null)
// Link posts: the same preview snapshot PostCard renders, tile-sized here.
const linkArtifact = computed(() =>
  props.item.post_kind === 'link' ? parsePostLinkArtifact(props.item.post_artifact) : null
)
const widgetModalOpen = ref(false)
// Click-to-zoom on the media cover (mirrors PostCard's lightbox).
const lightboxIndex = ref<number | null>(null)
// Clicking a quoted post opens the full interactive card (likes, reactions,
// comments) in a popup without leaving the tile mosaic.
const postModalId = ref<string | null>(null)

// Owner audience control on own post tiles (the You tab is the owner's home
// feed); read-only viewers just see the tier icon on restricted posts.
const supabase = useSupabaseClient<Database>()
const postVisibility = computed(() => asPostVisibility(props.item.post_visibility))
const canEditVisibility = computed(() => props.removable && props.item.activity_type === 'post')

const visibilityItems = computed(() => POST_VISIBILITIES.map((tier) => ({
  label: t(`community.visibility.${tier}`),
  icon: POST_VISIBILITY_ICONS[tier],
  type: 'checkbox' as const,
  checked: postVisibility.value === tier,
  onSelect: () => { void changeVisibility(tier) }
})))

async function changeVisibility(tier: PostVisibility) {
  if (tier === postVisibility.value) return
  const { error } = await supabase
    .from('profile_posts')
    .update({ visibility: tier })
    .eq('id', props.item.post_id)
  if (error) {
    notify({ level: 'error', title: t('community.visibility.changeFailed') })
    return
  }
  props.item.post_visibility = tier
  notify({ level: 'success', title: t('community.visibility.changed', { tier: t(`community.visibility.${tier}`) }) })
}

const typeMeta = computed(() => {
  switch (props.item.activity_type) {
    case 'comment':
      return { icon: 'i-lucide-message-circle', color: 'text-primary' }
    case 'like':
      return { icon: 'i-lucide-heart', color: 'text-error' }
    default:
      return { icon: 'i-lucide-square-pen', color: 'text-success' }
  }
})

const actionText = computed(() => {
  const name = authorName.value
  switch (props.item.activity_type) {
    case 'comment':
      return props.item.is_own_post
        ? t('account.profile.community.action.commentOwn')
        : t('account.profile.community.action.commentOn', { name })
    case 'like':
      return props.item.is_own_post
        ? t('account.profile.community.action.likeOwn')
        : t('account.profile.community.action.like', { name })
    default:
      return t('account.profile.community.action.post')
  }
})

// Show the target post as a quoted reference on comment tiles, and on like tiles
// for someone else's post — i.e. whenever the post itself isn't the headline.
const showPostQuote = computed(() =>
  props.item.activity_type === 'comment'
  || (props.item.activity_type === 'like' && !props.item.is_own_post)
)

</script>

<template>
  <article
    class="mb-3 break-inside-avoid overflow-hidden rounded-lg border border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/25 transition-colors hover:border-primary/40"
    :style="tileThemeVars"
  >
    <div class="flex items-center gap-2 px-3 pt-3">
      <component
        :is="ownerPath ? 'NuxtLink' : 'span'"
        :to="ownerPath || undefined"
        class="shrink-0 rounded-full"
        :style="ownerAccentStyle"
      >
        <UAvatar
          :src="ownerAvatar ?? undefined"
          :alt="ownerName"
          size="2xs"
          class="rounded-full"
        />
      </component>
      <div class="flex min-w-0 flex-1 items-center gap-1 text-[11px] leading-tight text-dimmed">
        <UIcon :name="typeMeta.icon" class="size-3.5 shrink-0" :class="typeMeta.color" />
        <span class="min-w-0 truncate">
          <component
            :is="ownerPath ? 'NuxtLink' : 'span'"
            :to="ownerPath || undefined"
            class="font-medium text-muted hover:underline"
          >
            {{ ownerName }}
          </component>
          {{ ' ' }}
          <template v-if="showPostQuote && authorPath && !item.is_own_post">
            {{ item.activity_type === 'comment' ? $t('account.profile.community.action.commentPrefix') : $t('account.profile.community.action.likePrefix') }}
            <NuxtLink :to="authorPath" class="font-medium text-primary hover:underline">@{{ item.author_username }}</NuxtLink>
          </template>
          <template v-else>{{ actionText }}</template>
        </span>
        <span class="shrink-0">· {{ relativeTime(item.activity_at) }}</span>
        <UIcon
          v-if="postVisibility !== 'public' && item.activity_type === 'post'"
          :name="POST_VISIBILITY_ICONS[postVisibility]"
          class="size-3 shrink-0"
          :title="$t(`community.visibility.${postVisibility}`)"
        />
      </div>
      <UDropdownMenu v-if="canEditVisibility" :items="visibilityItems" :content="{ align: 'end' }">
        <UButton
          :icon="POST_VISIBILITY_ICONS[postVisibility]"
          color="neutral"
          variant="ghost"
          size="3xs"
          square
          class="shrink-0 opacity-60 transition-opacity hover:opacity-100"
          :aria-label="t('community.visibility.menuLabel')"
        />
      </UDropdownMenu>
      <UButton
        v-if="removable && item.activity_type === 'post'"
        icon="i-lucide-trash-2"
        color="neutral"
        variant="ghost"
        size="3xs"
        square
        class="shrink-0 opacity-60 transition-opacity hover:opacity-100"
        :aria-label="t('account.profile.feed.delete')"
        @click="emit('delete')"
      />
    </div>

    <!-- Comment the profile wrote -->
    <p
      v-if="item.activity_type === 'comment' && item.comment_body"
      class="whitespace-pre-wrap px-3 pt-2 text-sm leading-6 text-default"
    >
      <CommunityRichText :body="item.comment_body" />
    </p>

    <!-- Headline post body (post tiles + own-post likes) -->
    <p
      v-if="!showPostQuote && item.post_body"
      class="whitespace-pre-wrap px-3 pt-2 text-sm leading-6 text-default"
      :class="{ 'line-clamp-6': item.activity_type !== 'post' }"
    >
      <CommunityRichText :body="item.post_body" />
    </p>

    <!-- Quoted target post (comment tiles + others' likes) -->
    <div
      v-if="showPostQuote"
      class="mx-3 mt-2 rounded-lg border border-[color-mix(in_oklch,gray_40%,transparent)] bg-default/60 px-2.5 py-2"
    >
      <div class="mb-1 flex items-center gap-1 text-[11px] text-dimmed">
        <NuxtLink v-if="authorPath" :to="authorPath" class="shrink-0 rounded-full" :style="authorAccentStyle">
          <UAvatar :src="item.author_avatar_url ?? undefined" :alt="authorName" size="3xs" class="rounded-full" />
        </NuxtLink>
        <UAvatar v-else :src="item.author_avatar_url ?? undefined" :alt="authorName" size="3xs" class="rounded-full" :style="authorAccentStyle" />
        <NuxtLink v-if="authorPath" :to="authorPath" class="min-w-0 truncate font-medium text-muted hover:underline">{{ authorName }}</NuxtLink>
        <span v-else class="min-w-0 truncate font-medium text-muted">{{ authorName }}</span>
        <span class="shrink-0">{{ authorCountryEmoji }}</span>
      </div>
      <p
        v-if="item.post_body"
        class="line-clamp-3 cursor-pointer whitespace-pre-wrap text-xs leading-5 text-muted transition-colors hover:text-default"
        role="button"
        :title="t('community.you.inbox.openPost')"
        @click="postModalId = item.post_id"
      ><CommunityRichText :body="item.post_body" /></p>
      <!-- Quoted link post: one compact row to the original (links out; the
           body click above still opens the post popup). -->
      <a
        v-if="linkArtifact"
        :href="linkArtifact.url"
        target="_blank"
        rel="noopener noreferrer nofollow"
        class="mt-1.5 flex items-center gap-1.5 rounded-md border border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/40 px-2 py-1.5 transition-colors hover:bg-elevated/70"
        @click.stop
      >
        <UIcon name="i-lucide-link" class="size-3 shrink-0 text-dimmed" />
        <span class="min-w-0 flex-1 truncate text-[11px] font-medium text-highlighted">
          {{ linkArtifact.title || linkArtifact.url }}
        </span>
        <span class="shrink-0 text-[10px] text-dimmed">{{ linkArtifact.siteName || linkArtifactDomain(linkArtifact) }}</span>
      </a>
      <!-- Quoted widget post: the widget itself, running. A title chip said
           nothing about what was shared — the whole point of a widget is what
           it renders, so the sandbox goes here too, just smaller. -->
      <div
        v-if="widgetArtifact"
        class="overflow-hidden rounded-md border border-[color-mix(in_oklch,gray_40%,transparent)]"
        :class="{ 'mt-1.5': item.post_body }"
      >
        <div class="flex items-center gap-1 border-b border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/40 px-2 py-1">
          <UIcon name="i-lucide-box" class="size-3 shrink-0 text-primary" />
          <span class="min-w-0 flex-1 truncate text-[11px] font-medium text-highlighted">{{ widgetArtifact.title || $t('account.profile.community.widget') }}</span>
          <UButton
            icon="i-lucide-maximize-2"
            color="neutral"
            variant="ghost"
            size="3xs"
            square
            :aria-label="t('account.profile.community.viewWidget')"
            :title="t('account.profile.community.viewWidget')"
            @click="widgetModalOpen = true"
          />
        </div>
        <CommunityWidgetPreview
          :post-id="`quote:${item.activity_id}`"
          :artifact="widgetArtifact"
          class="h-[160px]"
          compact
        />
      </div>
      <p v-else-if="isWidget && !item.post_body" class="flex items-center gap-1 text-xs text-muted">
        <UIcon name="i-lucide-box" class="size-3.5 text-primary" />{{ $t('account.profile.community.widget') }}
      </p>
    </div>

    <!-- Media cover. Click-to-zoom like PostCard: the cover crops (object-cover),
         the lightbox shows the media whole (and pages through the rest). -->
    <div v-if="cover" class="relative mt-2.5">
      <button
        type="button"
        class="block w-full cursor-zoom-in"
        :aria-label="t('community.mediaViewer.open')"
        @click.stop="lightboxIndex = 0"
      >
        <img
          v-if="cover.media_type === 'image'"
          :src="cover.url"
          :alt="`${ownerName} media`"
          class="max-h-72 w-full object-cover"
          loading="lazy"
        >
        <span v-else class="relative block">
          <video :src="cover.url" class="max-h-72 w-full bg-black object-cover" preload="metadata" muted playsinline />
          <span class="absolute inset-0 flex items-center justify-center">
            <UIcon name="i-lucide-play" class="size-8 text-white/90 drop-shadow" />
          </span>
        </span>
      </button>
      <span
        v-if="extraMedia"
        class="pointer-events-none absolute bottom-1.5 right-1.5 rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white"
      >+{{ extraMedia }}</span>
    </div>

    <!-- Live preview for headline widget posts with no media, expandable into
         a popup; falls back to the plain chip when the artifact won't parse. -->
    <div
      v-else-if="widgetArtifact && !showPostQuote"
      class="mx-3 mt-2.5 overflow-hidden rounded-lg border border-[color-mix(in_oklch,gray_40%,transparent)]"
    >
      <div class="flex items-center gap-1.5 border-b border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/40 px-2.5 py-1.5">
        <UIcon name="i-lucide-box" class="size-3.5 shrink-0 text-primary" />
        <span class="min-w-0 flex-1 truncate text-xs font-medium text-highlighted">{{ widgetArtifact.title || $t('account.profile.community.widget') }}</span>
        <UButton
          icon="i-lucide-maximize-2"
          color="neutral"
          variant="ghost"
          size="3xs"
          square
          :aria-label="t('account.profile.community.viewWidget')"
          :title="t('account.profile.community.viewWidget')"
          @click="widgetModalOpen = true"
        />
      </div>
      <CommunityWidgetPreview
        :post-id="item.post_id"
        :artifact="widgetArtifact"
        class="h-[220px]"
        compact
      />
    </div>
    <div
      v-else-if="isWidget && !showPostQuote"
      class="mx-3 mt-2.5 flex items-center gap-1.5 rounded-lg border border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/40 px-2.5 py-2 text-xs text-muted"
    >
      <UIcon name="i-lucide-box" class="size-4 shrink-0 text-primary" />
      <span class="truncate">{{ $t('account.profile.community.widget') }}</span>
    </div>

    <!-- Headline link post: the same preview card PostCard draws, tile-sized.
         One <a>, opens the original in a new tab. -->
    <a
      v-else-if="linkArtifact && !showPostQuote"
      :href="linkArtifact.url"
      target="_blank"
      rel="noopener noreferrer nofollow"
      class="group/link mx-3 mt-2.5 block overflow-hidden rounded-lg border border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/30 transition-colors hover:bg-elevated/60"
      @click.stop
    >
      <img
        v-if="linkArtifact.thumbnailUrl"
        :src="linkArtifact.thumbnailUrl"
        :alt="linkArtifact.title ?? ''"
        class="max-h-40 w-full border-b border-[color-mix(in_oklch,gray_40%,transparent)] object-cover"
        loading="lazy"
        referrerpolicy="no-referrer"
      >
      <span class="flex items-start gap-2 px-2.5 py-2">
        <span class="min-w-0 flex-1">
          <span class="block truncate text-xs font-medium text-highlighted group-hover/link:underline">
            {{ linkArtifact.title || linkArtifact.url }}
          </span>
          <span v-if="linkArtifact.description" class="mt-0.5 line-clamp-2 block text-[11px] leading-4 text-muted">
            {{ linkArtifact.description }}
          </span>
          <span class="mt-1 flex items-center gap-1 text-[10px] text-dimmed">
            <UIcon name="i-lucide-link" class="size-3 shrink-0" />
            <span class="truncate">{{ linkArtifact.siteName || linkArtifactDomain(linkArtifact) }}</span>
          </span>
        </span>
        <UIcon name="i-lucide-external-link" class="mt-0.5 size-3 shrink-0 text-dimmed" />
      </span>
    </a>

    <!-- Interaction counts -->
    <div class="flex flex-wrap items-center gap-1 px-3 pb-3 pt-2 text-[11px] text-dimmed">
      <CommunityReactionBar
        v-if="showInteractions"
        :post="interactionPost"
        :comment-count="item.comment_count"
        :comments-active="showComments"
        size="3xs"
        show-like-count
        @comments="showComments = !showComments"
      />
      <template v-else>
        <span class="flex items-center gap-1" :class="{ 'text-error': item.activity_type === 'like' }">
          <UIcon name="i-lucide-heart" class="size-3.5" />
          <span class="tabular-nums">{{ item.like_count }}</span>
        </span>
        <span class="flex items-center gap-1">
          <UIcon name="i-lucide-message-circle" class="size-3.5" />
          <span class="tabular-nums">{{ item.comment_count }}</span>
        </span>
      </template>
    </div>

    <CommunityComments v-if="showInteractions && showComments" :post-id="item.post_id" class="border-t border-[color-mix(in_oklch,gray_40%,transparent)] px-3 pb-3" />

    <!-- Widget popup: the same live sandboxed preview, at a comfortable size. -->
    <UiModal
      v-model:open="widgetModalOpen"
      :title="widgetArtifact?.title || t('account.profile.community.widget')"
      :ui="{ body: 'p-0 sm:p-0' }"
    >
      <template #body>
        <CommunityWidgetPreview
          v-if="widgetArtifact"
          :post-id="item.post_id"
          :artifact="widgetArtifact"
          class="h-[min(480px,64vh)]"
        />
      </template>
    </UiModal>

    <CommunityPostModal v-model:post-id="postModalId" />

    <CommunityMediaLightbox
      v-if="lightboxIndex !== null"
      :media="item.media"
      :model-value="lightboxIndex"
      @update:model-value="lightboxIndex = $event"
      @close="lightboxIndex = null"
    />
  </article>
</template>
