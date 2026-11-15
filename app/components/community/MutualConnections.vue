<script setup lang="ts">
import type { MutualConnections } from '~/composables/community/useMutualConnections'
defineProps<{ connections?: MutualConnections }>()
const { t } = useI18n({ useScope: 'global' })
</script>
<template>
  <div v-if="connections && (connections.friendsCount || connections.followedByCount)" class="space-y-1 text-xs text-muted" data-testid="mutual-connections">
    <div v-for="group in [
      { people: connections.friends, count: connections.friendsCount, label: 'community.followCards.mutualFriends' },
      { people: connections.followedBy, count: connections.followedByCount, label: 'community.followCards.followedBy' }
    ].filter(g => g.count > 0)" :key="group.label" class="flex items-center gap-2">
      <span class="flex -space-x-1">
        <UAvatar v-for="person in group.people" :key="person.id" :src="person.avatar_url ?? undefined" :alt="person.display_name || person.username || ''" size="2xs" :title="person.display_name || person.username || ''" />
      </span>
      <span>{{ t(group.label, { count: group.count }) }}</span>
    </div>
  </div>
</template>
