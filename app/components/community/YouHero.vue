<script setup lang="ts">
// Own-profile hero for the You tab: identity, bio, social counts, jump to the
// public page, and the switch into the in-tab profile editor (the editable
// profile lives HERE now — Account → Profile became Reputation). Keeps the
// header compact relative to AccountPublicProfile, but surfaces the same
// public-facing facts (bio + posts/followers/following).
import { countryFlagEmoji, countryName } from '~/utils/profile/country'
import { profileAccentRingStyle } from '~/utils/profile/accent'
import type { ProfileRelationKind } from '~/composables/account/useProfileRelations'
import type { Database } from '~/types/database.types'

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
</script>

<template>
  <div class="shrink-0 border-b border-default">
    <div
      class="h-20 bg-gradient-to-r from-primary/25 via-primary/10 to-elevated/60 bg-cover bg-center"
      :style="profile?.banner_url ? { backgroundImage: `url(${profile.banner_url})` } : {}"
    />
    <div class="px-3 pb-3">
      <div class="flex items-end justify-between gap-3">
        <span
          class="relative z-10 -mt-7 inline-block shrink-0 rounded-full ring-2 ring-default"
          :style="accentStyle"
        >
          <UAvatar
            :src="profile?.avatar_url ?? undefined"
            :alt="name"
            size="lg"
          />
        </span>
        <div class="flex shrink-0 items-center gap-1 pb-0.5">
          <UButton
            icon="i-lucide-pencil"
            size="xs"
            color="neutral"
            variant="soft"
            :label="t('community.you.editProfile')"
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

      <div class="mt-2 min-w-0">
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

    <AccountProfileRelationsModal
      v-model:open="relationsOpen"
      :profile-id="profile?.id ?? null"
      :kind="relationsKind"
      @follow-changed="onFollowChanged"
    />
  </div>
</template>
