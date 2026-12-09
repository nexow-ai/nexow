<script setup lang="ts">
// The wide Community panel's right-hand column, beside Home's timeline: what is
// happening around it. Narrow, the same blocks lead the timeline instead — the
// panel shows them in one place or the other, never both.
//
//   you          the viewer's level, points and earned badges (or, signed out, the
//                way in)
//   live         posts being reacted to right now, rooms on air
//   trending     this week's posts
//   people       creators worth following
//
// The column is 320px wide, so every block is laid out FOR that width: a card, or a
// list with one item a line. The rows of cards the feed uses (swipeable rails) were
// cut off mid-card here — a badge sliced at the edge, a third person half shown, two
// trending cards and an empty half column.
//
// The door to the DAO is not here: wide, it stands at the foot of the places list.
//
// `discovery` is off while the feed is narrowed (a scope, a hashtag, a category):
// the trending and people blocks describe the whole community, not that slice.
import type { CommunityFeedItem } from '~/types/profileFeed'

defineProps<{
  posts: CommunityFeedItem[]
  discovery: boolean
}>()

const emit = defineEmits<{
  'open-post': [postId: string]
  'open-room': [roomId: string]
  'open-profile': [username: string]
}>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openReputation } = useReputationPanel()
const { summary, load, rewardsTotal, claimingRewards } = useReputation()

/** The badges the viewer has earned, rarest first — a wrapped row, never a rail. */
const badges = computed(() => {
  const current = summary.value
  if (!current) return []
  const tier = ['bronze', 'silver', 'gold'] as const
  return [
    ...current.legendary.filter(medal => medal.earned).map(medal => ({ id: medal.id, icon: medal.icon, variant: 'legend' as const })),
    ...current.rare.filter(medal => medal.earned).map(medal => ({ id: medal.id, icon: medal.icon, variant: 'rare' as const })),
    ...current.achievements.filter(badge => badge.tier > 0).map(badge => ({ id: badge.id, icon: badge.icon, variant: tier[badge.tier - 1] ?? 'bronze' }))
  ]
})

watch(
  () => [auth.isAuthenticated.value, auth.userId.value] as const,
  ([authed]) => {
    if (import.meta.client && authed) void load()
  },
  { immediate: true }
)
</script>

<template>
  <div class="flex h-full flex-col gap-5 overflow-y-auto overflow-x-hidden bg-default/60 py-4" data-testid="community-context-column">
    <CommunityJoinCard />

    <section v-if="auth.isAuthenticated.value && summary" class="flex flex-col gap-2 px-3" data-testid="community-context-you">
      <header class="flex items-center gap-1.5">
        <UIcon name="i-lucide-trophy" class="size-4 text-primary" />
        <h3 class="min-w-0 flex-1 truncate text-xs font-semibold text-highlighted">{{ t('community.context.you') }}</h3>
        <UButton
          :label="t('community.context.seeReputation')"
          trailing-icon="i-lucide-chevron-right"
          color="neutral"
          variant="link"
          size="xs"
          class="-mr-1 shrink-0"
          @click="openReputation()"
        />
      </header>
      <AccountReputationLevelCard
        :summary="summary"
        :rewards-total="rewardsTotal"
        :claiming-rewards="claimingRewards"
      />
      <!-- Wrapped, so every badge is whole: a rail here sliced the last one at the
           column's edge. Each one opens the wall, where it explains itself. -->
      <ul v-if="badges.length" class="flex flex-wrap gap-1.5" data-testid="community-context-badges">
        <li v-for="badge in badges" :key="badge.id">
          <UTooltip :text="t(`account.reputation.achievements.${badge.id}.title`)">
            <button
              type="button"
              class="flex rounded-md outline-none transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-primary"
              :aria-label="t(`account.reputation.achievements.${badge.id}.title`)"
              @click="openReputation('badges')"
            >
              <AccountReputationHex :icon="badge.icon" :variant="badge.variant" size="sm" />
            </button>
          </UTooltip>
        </li>
      </ul>
    </section>

    <CommunityLiveStrip :posts="posts" @open="(id: string) => emit('open-post', id)" />
    <CommunityLiveRoomsRail @open="(id: string) => emit('open-room', id)" />

    <template v-if="discovery">
      <CommunityTrendingRail layout="list" @open="(post: CommunityFeedItem) => emit('open-post', post.id)" />
      <CommunityPeopleRail layout="list" @open-profile="(username: string) => emit('open-profile', username)" />
    </template>
  </div>
</template>
