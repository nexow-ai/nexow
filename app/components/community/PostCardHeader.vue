<script setup lang="ts">
// The post card's top line: who posted, when, and the one or two things you might
// do about it. One author block (it used to be written out twice — once as the
// profile button, once as a plain div) and a single meta line, so a thin panel
// shows "Ada 🇪🇸 · @ada · 5m" instead of a wrapping pile of chips.
import type { DropdownMenuItem } from '@nuxt/ui'
import { countryFlagEmoji } from '~/utils/profile/country'
import { profileAccentRingStyle } from '~/utils/profile/accent'
import { publicPostPath } from '~/utils/community/postUrl'
import { compactCount } from '~/marketplace/cardStats'
import { POST_VISIBILITY_ICONS, type PostVisibility } from '~/utils/community/postVisibility'

const props = withDefaults(defineProps<{
  postId: string
  profileId: string
  createdAt: string
  authorName: string
  authorUsername?: string | null
  authorAvatar?: string | null
  authorCountryCode?: string | null
  authorAccentColor?: string | null
  timeLabel: string
  edited?: boolean
  visibility: PostVisibility
  /** Shown in the meta line when supplied (feed rows). */
  viewCount?: number | null
  showFollow?: boolean
  following?: boolean
  /** Feed rows drop the Follow button once you follow (it is clutter there);
   *  other surfaces keep "Following" as a state you can tap back. */
  hideFollowing?: boolean
  isSelf?: boolean
  editable?: boolean
  isPinned?: boolean
  isContact?: boolean
  menu: DropdownMenuItem[][]
  /** Bigger avatar + name (feed cards); compact keeps the old density. */
  size?: 'md' | 'sm'
}>(), {
  authorUsername: null,
  authorAvatar: null,
  authorCountryCode: null,
  authorAccentColor: null,
  edited: false,
  viewCount: null,
  showFollow: false,
  following: false,
  hideFollowing: false,
  isSelf: false,
  editable: false,
  isPinned: false,
  isContact: false,
  size: 'sm'
})

const emit = defineEmits<{
  follow: []
  pin: [pinned: boolean]
  delete: []
  edit: []
  openProfile: []
}>()

const { t } = useI18n({ useScope: 'global' })

// Follow disappears once you follow — except right after you tapped it here, where
// it settles into "Following ✓" (and can be tapped back) instead of vanishing
// under your cursor.
const touchedFollow = ref(false)
const showFollowButton = computed(() =>
  props.showFollow && !props.isSelf && (!props.following || !props.hideFollowing || touchedFollow.value)
)

function onFollow() {
  touchedFollow.value = true
  emit('follow')
}

const flag = computed(() => countryFlagEmoji(props.authorCountryCode))
const ringStyle = computed(() => profileAccentRingStyle(props.authorAccentColor))
</script>

<template>
  <div class="flex shrink-0 items-start justify-between gap-2">
    <component
      :is="authorUsername ? 'button' : 'div'"
      :type="authorUsername ? 'button' : undefined"
      class="group/profile flex min-w-0 items-center gap-2.5 rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
      :class="authorUsername ? 'cursor-pointer' : ''"
      :aria-label="authorUsername ? `Open ${authorName} profile` : undefined"
      @click="authorUsername && emit('openProfile')"
    >
      <span class="shrink-0 rounded-full" :style="ringStyle">
        <UAvatar
          :src="authorAvatar ?? undefined"
          :alt="authorName"
          :size="size === 'md' ? 'md' : 'sm'"
          class="rounded-full"
        />
      </span>
      <span class="min-w-0">
        <span class="flex min-w-0 items-center gap-1">
          <span
            class="truncate font-semibold text-highlighted"
            :class="[size === 'md' ? 'text-[14px]' : 'text-sm', authorUsername ? 'group-hover/profile:underline' : '']"
          >{{ authorName }}</span>
          <span v-if="flag" class="shrink-0 text-xs leading-none">{{ flag }}</span>
          <UTooltip v-if="isContact" :text="t('community.friends.contactBadge')">
            <UIcon
              name="i-lucide-contact-round"
              class="size-3.5 shrink-0 text-primary/80"
              :aria-label="t('community.friends.contactBadge')"
            />
          </UTooltip>
        </span>
        <span class="flex min-w-0 items-center gap-1 text-[11px] leading-4 text-dimmed">
          <span v-if="authorUsername" class="truncate">@{{ authorUsername }}</span>
          <span v-if="authorUsername" aria-hidden="true">·</span>
          <NuxtLink
            :to="publicPostPath(postId)"
            class="shrink-0 hover:text-muted hover:underline"
            @click.stop
          >{{ timeLabel }}</NuxtLink>
          <span v-if="edited" class="shrink-0 italic">· {{ t('community.post.edited') }}</span>
          <UTooltip v-if="visibility !== 'public'" :text="t(`community.visibility.${visibility}`)">
            <UIcon :name="POST_VISIBILITY_ICONS[visibility]" class="size-3 shrink-0" />
          </UTooltip>
          <template v-if="viewCount != null && viewCount > 0">
            <span aria-hidden="true">·</span>
            <span
              class="inline-flex shrink-0 items-center gap-0.5"
              :aria-label="t('community.stats.views', { n: compactCount(viewCount) }, viewCount)"
            >
              <UIcon name="i-lucide-eye" class="size-3" />{{ compactCount(viewCount) }}
            </span>
          </template>
        </span>
        <span v-if="isContact" class="mt-1 flex max-w-full flex-wrap items-center gap-1">
          <CommunityFriendTagChips :friend-id="profileId" :max="2" />
        </span>
      </span>
    </component>

    <div class="flex shrink-0 items-center gap-0.5">
      <UButton
        v-if="showFollowButton"
        :label="following ? t('community.actions.following') : t('community.actions.follow')"
        :icon="following ? 'i-lucide-user-check' : 'i-lucide-user-plus'"
        :color="following ? 'neutral' : 'primary'"
        :variant="following ? 'subtle' : 'soft'"
        size="xs"
        class="rounded-full px-2.5"
        @click.stop="onFollow"
      />
      <UButton
        v-if="editable"
        :icon="isPinned ? 'i-lucide-pin-off' : 'i-lucide-pin'"
        :color="isPinned ? 'primary' : 'neutral'"
        variant="ghost"
        size="3xs"
        square
        :aria-label="isPinned ? t('account.profile.feed.unpin') : t('account.profile.feed.pin')"
        @click="emit('pin', !isPinned)"
      />
      <CommunityPostEditButton
        v-if="isSelf"
        :created-at="createdAt"
        @click="emit('edit')"
      />
      <UButton
        v-if="editable"
        icon="i-lucide-trash-2"
        color="error"
        variant="ghost"
        size="3xs"
        square
        :aria-label="t('account.profile.feed.delete')"
        @click="emit('delete')"
      />
      <!-- Works inside the Explore post modal too: popover-layer z sits above the
           modal layer via the app.config dropdownMenu/popover theme override. -->
      <UDropdownMenu :items="menu" :content="{ align: 'end' }">
        <UButton
          icon="i-lucide-ellipsis"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          class="rounded-full"
          :aria-label="t('community.post.moreActions')"
        />
      </UDropdownMenu>
    </div>
  </div>
</template>
