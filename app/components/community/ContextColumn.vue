<script setup lang="ts">
// The wide Community panel's right-hand column, beside Home's timeline: what is
// happening around it. Narrow, the same blocks lead the timeline instead — the
// panel shows them in one place or the other, never both.
//
//   you          the viewer's level, points and badges (or, signed out, the way in)
//   live         posts being reacted to right now, rooms on air
//   trending     this week's posts
//   people       creators worth following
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
</script>

<template>
  <div class="flex h-full flex-col gap-4 overflow-y-auto bg-default/60 py-4">
    <CommunityJoinCard />

    <section v-if="auth.isAuthenticated.value" class="px-3" data-testid="community-context-you">
      <p class="mb-2 flex items-center gap-1.5 text-xs font-semibold text-highlighted">
        <UIcon name="i-lucide-trophy" class="size-4 text-primary" />
        {{ t('community.context.you') }}
      </p>
      <AccountReputationStrip />
    </section>

    <CommunityLiveStrip :posts="posts" @open="(id: string) => emit('open-post', id)" />
    <CommunityLiveRoomsRail @open="(id: string) => emit('open-room', id)" />

    <template v-if="discovery">
      <CommunityTrendingRail @open="(post: CommunityFeedItem) => emit('open-post', post.id)" />
      <CommunityPeopleRail @open-profile="(username: string) => emit('open-profile', username)" />
    </template>
  </div>
</template>
