<script setup lang="ts">
// Own-profile hero for the You tab: identity, bio, social counts, jump to the
// public page, and the switch into the in-tab profile editor (the editable
// profile lives HERE now — Account → Profile became Reputation). Keeps the
// header compact relative to AccountPublicProfile, but surfaces the same
// public-facing facts (bio + posts/followers/following).
//
// `collapse` (0..1) is driven by the feed/board scroller in YouTab — the banner,
// bio and stats compress into a single identity row as the user scrolls.
import { countryFlagEmoji, countryName } from '~/utils/profile/country'
import { profileAccentRingStyle } from '~/utils/profile/accent'
import type { ProfileRelationKind } from '~/composables/account/useProfileRelations'
import type { Database } from '~/types/database.types'

const props = withDefaults(defineProps<{
  /** 0 = full hero, 1 = single-row compact header. */
  collapse?: number
}>(), {
  collapse: 0
})

const emit = defineEmits<{ edit: [] }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const supabase = useSupabaseClient<Database>()

const profile = computed(() => auth.profile.value)
const name = computed(() => profile.value?.display_name || profile.value?.username || t('community.post.unnamed'))
const countryEmoji = computed(() => countryFlagEmoji(profile.value?.country_code))
const countryTitle = computed(() => countryName(profile.value?.country_code) ?? t('account.profile.countryWorld'))
const accentStyle = computed(() => profileAccentRingStyle(profile.value?.accent_color))

const counts = ref<{ posts: number, followers: number, following: number } | null>(null)
const stats = computed(() => counts.value ?? { posts: 0, followers: 0, following: 0 })

let countsRequestSeq = 0

async function loadCounts(profileId: string) {
  const seq = ++countsRequestSeq
  try {
    const [posts, followers, following] = await Promise.all([
      supabase.from('profile_posts').select('id', { count: 'exact', head: true }).eq('profile_id', profileId),
      supabase.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', profileId),
      supabase.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('follower_id', profileId)
    ])
    if (seq !== countsRequestSeq) return
    counts.value = {
      posts: posts.count ?? 0,
      followers: followers.count ?? 0,
      following: following.count ?? 0
    }
  } catch {
    if (seq !== countsRequestSeq) return
    counts.value = { posts: 0, followers: 0, following: 0 }
  }
}

watch(
  () => profile.value?.id,
  (profileId) => {
    if (!profileId) {
      countsRequestSeq++
      counts.value = { posts: 0, followers: 0, following: 0 }
      return
    }
    counts.value = null
    void loadCounts(profileId)
  },
  { immediate: true }
)

const relationsOpen = ref(false)
const relationsKind = ref<ProfileRelationKind>('followers')

function openRelations(kind: ProfileRelationKind) {
  relationsKind.value = kind
  relationsOpen.value = true
}

function onFollowChanged() {
  const id = profile.value?.id
  if (id) void loadCounts(id)
}

// Clamp once so template math never sees out-of-range values from the parent.
const c = computed(() => Math.min(1, Math.max(0, props.collapse)))
const expand = computed(() => 1 - c.value)
// Compact identity (name beside avatar) crossfades in over the last half of the
// collapse so it doesn't fight the full name block below.
const compactLabelOpacity = computed(() => Math.min(1, Math.max(0, (c.value - 0.45) / 0.35)))
</script>

<template>
  <div
    class="shrink-0 border-b border-default bg-default"
    :style="{ '--you-collapse': String(c) }"
    :data-collapsed="c >= 0.95 ? '' : undefined"
  >
    <div
      class="origin-top overflow-hidden bg-gradient-to-r from-primary/25 via-primary/10 to-elevated/60 bg-cover bg-center"
      :style="{
        height: `${5.5 * expand}rem`,
        opacity: String(expand),
        backgroundImage: profile?.banner_url ? `url(${profile.banner_url})` : undefined
      }"
    />
    <div
      class="px-3"
      :style="{
        paddingBottom: `${0.75 * Math.max(expand, 0.35)}rem`,
        paddingTop: `${0.35 * c}rem`
      }"
    >
      <div class="flex items-center gap-2" :class="c < 0.5 ? 'items-end' : 'items-center'">
        <span
          class="relative z-10 inline-block shrink-0 rounded-full ring-2 ring-default"
          :style="{
            ...accentStyle,
            marginTop: `${-2.5 * expand}rem`,
            transform: `scale(${1 - 0.45 * c})`,
            transformOrigin: c < 0.5 ? 'bottom left' : 'left center'
          }"
        >
          <UAvatar
            :src="profile?.avatar_url ?? undefined"
            :alt="name"
            size="3xl"
            class="size-16 text-xl"
          />
        </span>

        <!-- Compact identity: slides in beside the shrinking avatar -->
        <div
          class="min-w-0 flex-1"
          :style="{
            opacity: String(compactLabelOpacity),
            maxWidth: compactLabelOpacity > 0 ? '100%' : '0',
            transform: `translateY(${(1 - compactLabelOpacity) * 4}px)`
          }"
        >
          <div class="flex min-w-0 items-center gap-1.5">
            <p class="truncate text-sm font-semibold text-highlighted">{{ name }}</p>
            <span class="shrink-0 text-sm leading-none" :title="countryTitle">{{ countryEmoji }}</span>
          </div>
          <p v-if="profile?.username" class="truncate text-[11px] text-dimmed">{{ '@' + profile.username }}</p>
        </div>

        <div
          class="ml-auto flex shrink-0 items-center gap-1"
          :class="c < 0.5 ? 'pb-0.5' : ''"
        >
          <UButton
            icon="i-lucide-pencil"
            size="xs"
            color="neutral"
            variant="soft"
            :label="c < 0.7 ? t('community.you.editProfile') : undefined"
            :square="c >= 0.7"
            :aria-label="t('community.you.editProfile')"
            @click="emit('edit')"
          />
          <UTooltip v-if="profile?.username" :text="t('community.you.viewPublic')">
            <UButton
              :to="`/${profile.username}`"
              target="_blank"
              icon="i-lucide-external-link"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              :aria-label="t('community.you.viewPublic')"
            />
          </UTooltip>
        </div>
      </div>

      <!-- Expanded details: name/bio/stats — clipped out as collapse rises -->
      <div
        class="overflow-hidden"
        :style="{
          maxHeight: `${7.5 * expand}rem`,
          opacity: String(expand),
          transform: `translateY(${-0.5 * c}rem)`,
          marginTop: `${0.5 * expand}rem`,
          pointerEvents: c > 0.85 ? 'none' : undefined
        }"
      >
        <div class="min-w-0">
          <div class="flex min-w-0 items-center gap-1.5">
            <p class="truncate text-sm font-semibold text-highlighted">{{ name }}</p>
            <span class="shrink-0 text-sm leading-none" :title="countryTitle">{{ countryEmoji }}</span>
            <span
              v-if="profile?.accent_color"
              class="size-2 shrink-0 rounded-full"
              :style="{ backgroundColor: profile.accent_color }"
              :title="t('account.profile.color')"
            />
          </div>
          <p v-if="profile?.username" class="truncate text-[11px] text-dimmed">{{ '@' + profile.username }}</p>
          <p
            v-if="profile?.description"
            class="mt-1.5 whitespace-pre-wrap text-xs leading-5 text-muted"
          >
            {{ profile.description }}
          </p>
          <p v-else class="mt-1.5 text-xs text-dimmed">{{ t('account.profile.emptyBio') }}</p>

          <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <span>
              <span class="font-semibold tabular-nums text-highlighted">{{ stats.posts }}</span>
              {{ ' ' + t('account.profile.hero.posts', stats.posts) }}
            </span>
            <button
              type="button"
              class="underline-offset-2 transition-colors hover:text-default hover:underline"
              @click="openRelations('followers')"
            >
              <span class="font-semibold tabular-nums text-highlighted">{{ stats.followers }}</span>
              {{ ' ' + t('account.profile.hero.followers', stats.followers) }}
            </button>
            <button
              type="button"
              class="underline-offset-2 transition-colors hover:text-default hover:underline"
              @click="openRelations('following')"
            >
              <span class="font-semibold tabular-nums text-highlighted">{{ stats.following }}</span>
              {{ ' ' + t('account.profile.hero.following') }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <AccountProfileRelationsModal
      v-model:open="relationsOpen"
      :profile-id="profile?.id ?? null"
      :kind="relationsKind"
      @follow-changed="onFollowChanged"
    />
  </div>
</template>
