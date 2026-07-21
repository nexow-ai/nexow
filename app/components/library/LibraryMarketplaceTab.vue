<script setup lang="ts">
import { notify } from '~/utils/notify'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import type { CommunityFeedItem } from '~/types/profileFeed'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const feed = useCommunityFeed()

const postIds = computed(() => feed.items.value.map(item => item.id))
provide(PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions(postIds))

async function loadMarketplace() {
  await feed.loadInitial('marketplace')
  feed.startRealtime()
}

async function onFollow(post: CommunityFeedItem) {
  const uid = auth.userId.value
  if (!uid) return openAuth('email')
  const { error } = await feed.toggleFollow(post.profile_id, uid, post.following_author)
  if (error) notify({ level: 'error', title: t('community.actions.followFailed') })
}

onMounted(() => { void loadMarketplace() })
watch(() => auth.isAuthenticated.value, () => { void loadMarketplace() })
onBeforeUnmount(() => feed.stopRealtime())
</script>

<template>
  <CommunityFeed
    :items="feed.items.value"
    :loading="feed.loading.value"
    :loading-more="feed.loadingMore.value"
    :done="feed.done.value"
    :error="feed.error.value"
    :empty-text="t('library.marketplaceEmpty')"
    @load-more="feed.loadMore()"
    @follow="onFollow"
  />
</template>
