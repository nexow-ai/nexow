<script setup lang="ts">
// Public profile hero: banner, identity, social stats and the action row
// (Follow / Message / Share / report-block menu). Presentational — the
// page owns the state and handlers; report reasons mirror the post menu.
// Share is self-contained: the menu (OS sheet / messengers / copy link)
// derives its URL straight from the profile handle.
import { countryFlagEmoji, countryName } from '~/utils/profile/country'
import { profileAccentRingStyle } from '~/utils/profile/accent'
import { publicProfileUrl } from '~/utils/profile/publicUrl'
import type { PublicProfile } from '~/types/profileFeed'
import type { ReportReason } from '~/composables/community/useCommunityReport'

const props = defineProps<{
  profile: PublicProfile
  postsCount: number
  followersCount: number
  followingCount: number
  isSelf: boolean
  authed: boolean
  following: boolean
  followPending: boolean
  canDm: boolean
  avatarUploading?: boolean
  bannerUploading?: boolean
}>()

const emit = defineEmits<{
  (e: 'follow'): void
  (e: 'message'): void
  (e: 'report', reason: ReportReason): void
  (e: 'block'): void
  (e: 'edit-avatar'): void
  (e: 'edit-banner'): void
  (e: 'show-relations', kind: 'followers' | 'following'): void
}>()

const { t } = useI18n({ useScope: 'global' })

const REPORT_REASONS: ReportReason[] = ['spam', 'harassment', 'illegal', 'sexual', 'other']

const displayName = computed(() => props.profile.display_name || props.profile.username || t('community.post.unnamed'))
const shareUrl = computed(() => props.profile.username ? publicProfileUrl(props.profile.username) : '')
const shareText = computed(() => t('community.share.profileTitle', {
  name: props.profile.username ? `${displayName.value} (@${props.profile.username})` : displayName.value
}))
const countryEmoji = computed(() => countryFlagEmoji(props.profile.country_code))
const countryTitle = computed(() => countryName(props.profile.country_code) ?? undefined)
const accentStyle = computed(() => profileAccentRingStyle(props.profile.accent_color))

const overflowMenu = computed(() => [[
  {
    label: t('account.profile.hero.report'),
    icon: 'i-lucide-flag',
    children: REPORT_REASONS.map((reason) => ({
      label: t(`community.report.reasons.${reason}`),
      onSelect: () => emit('report', reason)
    }))
  },
  {
    label: t('account.profile.hero.block'),
    icon: 'i-lucide-shield-ban',
    color: 'error' as const,
    onSelect: () => emit('block')
  }
]])
</script>

<template>
  <section>
    <div
      class="relative h-36 w-full bg-cover bg-center sm:h-44"
      :class="profile.banner_url ? '' : 'bg-elevated/60'"
      :style="profile.banner_url ? { backgroundImage: `url(${profile.banner_url})` } : {}"
    >
      <div class="absolute inset-0 bg-gradient-to-t from-black/30 to-transparent" />
      <UButton
        v-if="isSelf"
        icon="i-lucide-image"
        color="neutral"
        variant="solid"
        size="xs"
        square
        class="absolute right-2 top-2 opacity-90"
        :loading="bannerUploading"
        :aria-label="t('account.profile.banner')"
        @click="emit('edit-banner')"
      />
    </div>

    <div class="px-4 sm:px-6">
      <div class="flex items-end justify-between gap-3">
        <span class="relative z-10 -mt-10 inline-block shrink-0 rounded-full ring-4 ring-default sm:-mt-12" :style="accentStyle">
          <UAvatar :src="profile.avatar_url ?? undefined" :alt="displayName" size="3xl" class="size-20 text-2xl sm:size-24" />
          <UButton
            v-if="isSelf"
            icon="i-lucide-camera"
            color="neutral"
            variant="solid"
            size="xs"
            square
            class="absolute bottom-0.5 right-0.5"
            :loading="avatarUploading"
            :aria-label="t('account.profile.change')"
            @click="emit('edit-avatar')"
          />
        </span>
        <div class="flex shrink-0 items-center gap-1.5 pb-1">
          <template v-if="!isSelf">
            <UButton
              :label="following ? t('community.actions.following') : t('community.actions.follow')"
              :icon="following ? 'i-lucide-user-check' : 'i-lucide-user-plus'"
              :color="following ? 'neutral' : 'primary'"
              :variant="following ? 'subtle' : 'solid'"
              size="sm"
              :loading="followPending"
              @click="emit('follow')"
            />
            <UTooltip
              v-if="authed"
              :text="canDm ? t('account.profile.hero.message') : t('community.messages.needsMutualShort')"
            >
              <UButton
                icon="i-lucide-mail"
                color="neutral"
                variant="subtle"
                size="sm"
                square
                :disabled="!canDm"
                :aria-label="t('account.profile.hero.message')"
                @click="emit('message')"
              />
            </UTooltip>
          </template>
          <CommunityShareMenu
            v-if="shareUrl"
            :url="shareUrl"
            :text="shareText"
            :title="shareText"
            :copied-title="t('account.profile.publicLinkCopied')"
            size="sm"
          />
          <UDropdownMenu v-if="authed && !isSelf" :items="overflowMenu" :content="{ align: 'end' }">
            <UButton
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="ghost"
              size="sm"
              square
              :aria-label="t('community.post.moreActions')"
            />
          </UDropdownMenu>
        </div>
      </div>

      <div class="mt-2.5">
        <h1 class="flex min-w-0 items-center gap-1.5 text-lg font-semibold text-highlighted">
          <span class="truncate">{{ displayName }}</span>
          <span v-if="countryEmoji" class="shrink-0 text-base leading-none" :title="countryTitle">{{ countryEmoji }}</span>
          <span
            v-if="profile.accent_color"
            class="size-2.5 shrink-0 rounded-full"
            :style="{ backgroundColor: profile.accent_color }"
          />
        </h1>
        <p v-if="profile.username" class="text-sm text-primary">@{{ profile.username }}</p>
        <p v-if="profile.description" class="mt-2 whitespace-pre-wrap text-sm leading-6 text-default">
          {{ profile.description }}
        </p>
      </div>

      <div class="mt-3 flex items-center gap-4 text-sm">
        <span class="text-muted">
          <span class="font-semibold tabular-nums text-highlighted">{{ postsCount }}</span>
          {{ ' ' + t('account.profile.hero.posts', postsCount) }}
        </span>
        <button
          type="button"
          class="text-muted underline-offset-2 transition-colors hover:text-default hover:underline"
          @click="emit('show-relations', 'followers')"
        >
          <span class="font-semibold tabular-nums text-highlighted">{{ followersCount }}</span>
          {{ ' ' + t('account.profile.hero.followers', followersCount) }}
        </button>
        <button
          type="button"
          class="text-muted underline-offset-2 transition-colors hover:text-default hover:underline"
          @click="emit('show-relations', 'following')"
        >
          <span class="font-semibold tabular-nums text-highlighted">{{ followingCount }}</span>
          {{ ' ' + t('account.profile.hero.following') }}
        </button>
      </div>
    </div>
  </section>
</template>
