<script setup lang="ts">
// Public profile hero: banner, identity, social stats and the action row
// (Connect / Follow / Message / Share / report-block menu). Presentational — the
// page owns the state and handlers; report reasons mirror the post menu.
// Share is self-contained: the menu (OS sheet / messengers / copy link)
// derives its URL straight from the profile handle.
//
// Connect vs Follow are two different asks and both stay visible: following is
// one-way and silent, connecting is a request the other person answers, and
// accepting makes the pair mutual (so DMs open). `connectState` collapses the
// whole handshake into the one button that makes sense right now — and
// disappears once the pair is connected, because there is nothing left to ask.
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
  /** 'none' → offer to connect · 'pendingOut' → we asked, waiting · 'pendingIn'
   *  → they asked us · 'connected' → already mutual, nothing to ask. */
  connectState?: 'none' | 'pendingOut' | 'pendingIn' | 'connected'
  connectPending?: boolean
  avatarUploading?: boolean
  bannerUploading?: boolean
  /** Side-panel scale: same hero, tighter banner/paddings/controls so it fits a
   *  ~380px column without a different layout. */
  dense?: boolean
  /** Owner surface that hosts the profile editor (the You tab) — adds the
   *  "Edit profile" entry point next to Share. */
  canEdit?: boolean
}>()

const emit = defineEmits<{
  (e: 'follow'): void
  (e: 'connect'): void
  (e: 'withdraw-connect'): void
  (e: 'accept-connect'): void
  (e: 'message'): void
  (e: 'report', reason: ReportReason): void
  (e: 'block'): void
  (e: 'edit'): void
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

// Signed-out visitors get no Connect button at all: a request needs an account
// to come from, and a button that only ever opens the sign-in modal is noise on
// a page people mostly reach from a shared link.
const connect = computed(() => props.connectState ?? 'none')
const showConnect = computed(() => !props.isSelf && props.authed && connect.value !== 'connected')

// The dense variant is the same hero at panel scale: nothing is dropped, only
// the banner, the gutters, the avatar and the controls step down one size.
const actionSize = computed(() => (props.dense ? 'xs' as const : 'sm' as const))

// `dense` says "this is a panel", not how wide that panel is — the user drags it
// anywhere between 240px and 960px. So the action row measures ITSELF and drops
// its labels when they no longer fit beside the avatar; a viewport media query
// would answer about the window, which is the wrong element entirely.
const heroEl = useTemplateRef<HTMLElement>('heroEl')
const heroWidth = ref(0)
let widthObserver: ResizeObserver | null = null

onMounted(() => {
  const el = heroEl.value
  if (!el) return
  heroWidth.value = el.clientWidth
  if (typeof ResizeObserver === 'undefined') return
  widthObserver = new ResizeObserver((entries) => {
    const entry = entries[0]
    if (entry) heroWidth.value = entry.contentRect.width
  })
  widthObserver.observe(el)
})

onBeforeUnmount(() => {
  widthObserver?.disconnect()
  widthObserver = null
})

/** Room the labelled buttons need next to the avatar: the owner carries one
 *  ("Edit profile"), a visitor carries two (Connect + Follow) plus the icons. */
const roomyActions = computed(() => {
  if (heroWidth.value <= 0) return true // unmeasured (SSR, first paint): assume room
  return heroWidth.value >= (props.isSelf ? 300 : 400)
})

const connectButton = computed(() => {
  if (connect.value === 'pendingOut') {
    return {
      label: t('community.connect.requested'),
      icon: 'i-lucide-clock',
      color: 'neutral' as const,
      variant: 'subtle' as const,
      tooltip: t('community.connect.withdrawHint'),
      event: 'withdraw-connect' as const
    }
  }
  if (connect.value === 'pendingIn') {
    return {
      label: t('community.connect.requests.accept'),
      icon: 'i-lucide-check',
      color: 'primary' as const,
      variant: 'solid' as const,
      tooltip: t('community.connect.acceptHint'),
      event: 'accept-connect' as const
    }
  }
  return {
    label: t('community.connect.action'),
    icon: 'i-lucide-user-round-plus',
    color: 'primary' as const,
    variant: 'solid' as const,
    tooltip: t('community.connect.actionHint'),
    event: 'connect' as const
  }
})

// Spelled out rather than emit(<union>): the typed emits are call signatures,
// which can't be invoked with a union of their event names.
function onConnectClick() {
  const event = connectButton.value.event
  if (event === 'withdraw-connect') emit('withdraw-connect')
  else if (event === 'accept-connect') emit('accept-connect')
  else emit('connect')
}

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
  <!-- The hero fills a 1200px page column and a 240px side panel alike, so the
       action row sizes itself from `heroEl`'s measured width (see roomyActions)
       rather than from a viewport breakpoint that can't tell the two apart. -->
  <section ref="heroEl">
    <div
      class="relative w-full bg-cover bg-center"
      :class="[
        dense ? 'h-48' : 'h-56 sm:h-72',
        profile.banner_url ? '' : 'bg-elevated/60'
      ]"
      :style="profile.banner_url ? { backgroundImage: `url(${profile.banner_url})` } : {}"
    >
      <div class="absolute inset-0 bg-gradient-to-t from-black/30 to-transparent" />
      <UButton
        v-if="isSelf"
        icon="i-lucide-upload"
        color="neutral"
        variant="solid"
        size="xs"
        square
        class="absolute right-2 top-2 size-5 rounded-full !bg-white/40 text-black shadow-sm backdrop-blur-sm hover:!bg-white/55"
        :ui="{ base: 'p-0 gap-0 justify-center items-center', leadingIcon: 'size-2.5' }"
        :loading="bannerUploading"
        :aria-label="t('account.profile.banner')"
        @click="emit('edit-banner')"
      />
    </div>

    <div :class="dense ? 'px-3' : 'px-4 sm:px-6'">
      <div class="flex items-end justify-between gap-3">
        <span
          class="relative z-10 inline-block shrink-0 rounded-full ring-4 ring-default"
          :class="dense ? '-mt-10' : '-mt-12 sm:-mt-14'"
          :style="accentStyle"
        >
          <UAvatar
            :src="profile.avatar_url ?? undefined"
            :alt="displayName"
            size="3xl"
            class="text-2xl"
            :class="dense ? 'size-20' : 'size-24 sm:size-28'"
          />
          <UButton
            v-if="isSelf"
            icon="i-lucide-upload"
            color="neutral"
            variant="solid"
            size="xs"
            square
            class="absolute bottom-0.5 right-0.5 size-5 rounded-full !bg-white/40 text-black shadow-sm backdrop-blur-sm hover:!bg-white/55"
            :ui="{ base: 'p-0 gap-0 justify-center items-center', leadingIcon: 'size-2.5' }"
            :loading="avatarUploading"
            :aria-label="t('account.profile.change')"
            @click="emit('edit-avatar')"
          />
        </span>
        <div class="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5 pb-1">
          <template v-if="!isSelf">
            <UTooltip v-if="showConnect" :text="connectButton.tooltip">
              <UButton
                :label="roomyActions ? connectButton.label : undefined"
                :square="!roomyActions"
                :icon="connectButton.icon"
                :color="connectButton.color"
                :variant="connectButton.variant"
                :size="actionSize"
                :loading="connectPending"
                :aria-label="connectButton.label"
                @click="onConnectClick"
              />
            </UTooltip>
            <!-- The tooltip only earns its keep once the label is gone. -->
            <UTooltip
              :text="following ? t('community.actions.following') : t('community.actions.follow')"
              :disabled="roomyActions"
            >
              <UButton
                :label="roomyActions
                  ? (following ? t('community.actions.following') : t('community.actions.follow'))
                  : undefined"
                :square="!roomyActions"
                :icon="following ? 'i-lucide-user-check' : 'i-lucide-user-plus'"
                :color="following ? 'neutral' : showConnect ? 'neutral' : 'primary'"
                :variant="following || showConnect ? 'subtle' : 'solid'"
                :size="actionSize"
                :loading="followPending"
                :aria-label="following ? t('community.actions.following') : t('community.actions.follow')"
                @click="emit('follow')"
              />
            </UTooltip>
            <UTooltip
              v-if="authed"
              :text="canDm ? t('account.profile.hero.message') : t('community.messages.needsMutualShort')"
            >
              <UButton
                icon="i-lucide-mail"
                color="neutral"
                variant="subtle"
                :size="actionSize"
                square
                :disabled="!canDm"
                :aria-label="t('account.profile.hero.message')"
                @click="emit('message')"
              />
            </UTooltip>
            <!-- Tagging is the rung above connecting, so the control lives right
                 where the Connect button used to be: once there is nothing left
                 to ask, the question becomes "who is this person to me?". -->
            <CommunityFriendTagMenu
              v-if="authed && connect === 'connected'"
              :friend-id="profile.id"
              is-friend
              :name="displayName"
              icon-only
              size="sm"
            />
          </template>
          <UTooltip v-if="isSelf && canEdit" :text="t('community.you.editProfile')" :disabled="roomyActions">
            <UButton
              icon="i-lucide-pencil"
              color="neutral"
              variant="soft"
              :size="actionSize"
              :square="!roomyActions"
              :label="roomyActions ? t('community.you.editProfile') : undefined"
              :aria-label="t('community.you.editProfile')"
              @click="emit('edit')"
            />
          </UTooltip>
          <CommunityShareMenu
            v-if="shareUrl"
            :url="shareUrl"
            :text="shareText"
            :title="shareText"
            :copied-title="t('account.profile.publicLinkCopied')"
            :size="actionSize"
          />
          <UDropdownMenu v-if="authed && !isSelf" :items="overflowMenu" :content="{ align: 'end' }">
            <UButton
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="ghost"
              :size="actionSize"
              square
              :aria-label="t('community.post.moreActions')"
            />
          </UDropdownMenu>
        </div>
      </div>

      <div class="mt-2.5">
        <h1
          class="flex min-w-0 items-center gap-1.5 font-semibold text-highlighted"
          :class="dense ? 'text-base' : 'text-lg'"
        >
          <span class="truncate">{{ displayName }}</span>
          <UTooltip v-if="countryEmoji" :text="countryTitle">
            <span class="shrink-0 text-base leading-none">{{ countryEmoji }}</span>
          </UTooltip>
          <span
            v-if="profile.accent_color"
            class="size-2.5 shrink-0 rounded-full"
            :style="{ backgroundColor: profile.accent_color }"
          />
          <!-- The viewer's own labels, beside the name they gave them to. -->
          <CommunityFriendTagChips v-if="!isSelf" :friend-id="profile.id" class="shrink-0" />
        </h1>
        <p v-if="profile.username" class="text-sm text-primary">@{{ profile.username }}</p>
        <p
          v-if="profile.description"
          class="mt-2 whitespace-pre-wrap text-default"
          :class="dense ? 'text-xs leading-5' : 'text-sm leading-6'"
        >
          {{ profile.description }}
        </p>
        <!-- Owner-picked badges (responsive rail — container queries, not viewport). -->
        <AccountShowcaseBadges :badges="profile.showcase_badges" :dense="dense" />
      </div>

      <!-- flex-wrap: three counts + their nouns run past a 240px column in any
           language, and a wrapped second line beats a clipped one. -->
      <div
        class="mt-3 flex flex-wrap items-center gap-y-1"
        :class="dense ? 'gap-x-3 text-xs' : 'gap-x-4 text-sm'"
      >
        <span class="text-muted">
          <span class="font-semibold tabular-nums text-highlighted">{{ postsCount }}</span>
          {{ t('account.profile.hero.posts', postsCount) }}
        </span>
        <button
          type="button"
          class="text-muted underline-offset-2 transition-colors hover:text-default hover:underline"
          @click="emit('show-relations', 'followers')"
        >
          <span class="font-semibold tabular-nums text-highlighted">{{ followersCount }}</span>
          {{ t('account.profile.hero.followers', followersCount) }}
        </button>
        <button
          type="button"
          class="text-muted underline-offset-2 transition-colors hover:text-default hover:underline"
          @click="emit('show-relations', 'following')"
        >
          <span class="font-semibold tabular-nums text-highlighted">{{ followingCount }}</span>
          {{ t('account.profile.hero.following') }}
        </button>
      </div>
    </div>
  </section>
</template>
