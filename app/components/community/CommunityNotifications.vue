<script setup lang="ts">
// The notifications inbox (auth-only). Reads the shared singleton store; the panel
// owns loading + realtime. Shows who did what, with unread dots and mark-all-read.
import type { CommunityNotification } from '~/types/profileFeed'

const { t } = useI18n({ useScope: 'global' })
const { items, loading, loadingMore, hasMore, unreadCount, loadMore, markAllRead } = useCommunityNotifications()
const osNotify = useOsNotifications()

function actorName(n: CommunityNotification): string {
  return n.actor?.display_name || n.actor?.username || t('community.post.unnamed')
}

function actorPath(n: CommunityNotification): string {
  return n.actor?.username ? `/${n.actor.username}` : ''
}

function actionText(n: CommunityNotification): string {
  return t(`community.notifications.actions.${n.type}`)
}

function iconFor(type: CommunityNotification['type']): string {
  if (type === 'like') return 'i-lucide-heart'
  if (type === 'comment') return 'i-lucide-message-circle'
  if (type === 'mention') return 'i-lucide-at-sign'
  return 'i-lucide-user-plus'
}

function relativeTime(value: string): string {
  const then = Date.parse(value)
  if (Number.isNaN(then)) return ''
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (secs < 60) return t('community.time.now')
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(then).toLocaleDateString()
}
</script>

<template>
  <div class="flex h-full flex-col">
    <div class="flex shrink-0 items-center justify-between gap-2 border-b border-default px-3 py-1.5">
      <span class="text-xs font-semibold text-highlighted">{{ $t('community.notifications.title') }}</span>
      <div class="flex items-center gap-1">
        <UTooltip
          v-if="osNotify.supported"
          :text="osNotify.enabled.value ? t('community.notifications.osOn') : t('community.notifications.osOff')"
        >
          <UButton
            :icon="osNotify.enabled.value ? 'i-lucide-bell-ring' : 'i-lucide-bell-off'"
            :color="osNotify.enabled.value ? 'primary' : 'neutral'"
            :variant="osNotify.enabled.value ? 'soft' : 'ghost'"
            size="3xs"
            square
            :aria-label="osNotify.enabled.value ? t('community.notifications.osOn') : t('community.notifications.osOff')"
            @click="osNotify.toggle()"
          />
        </UTooltip>
        <UButton
          v-if="unreadCount > 0"
          :label="$t('community.notifications.markAllRead')"
          color="neutral"
          variant="ghost"
          size="3xs"
          @click="markAllRead"
        />
      </div>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto">
      <div v-if="loading && !items.length" class="flex justify-center py-6">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
      </div>

      <div v-else-if="!items.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
        <UIcon name="i-lucide-bell" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ $t('community.notifications.empty') }}</p>
      </div>

      <ul v-else class="flex flex-col">
        <li
          v-for="n in items"
          :key="n.id"
          class="flex items-center gap-2 border-b border-default px-3 py-2.5"
          :class="n.read ? '' : 'bg-primary/5'"
        >
          <NuxtLink
            v-if="actorPath(n)"
            :to="actorPath(n)"
            class="group/profile flex min-w-0 flex-1 items-center gap-2 rounded-md"
          >
            <span class="relative shrink-0 rounded-full">
              <UAvatar :src="n.actor?.avatar_url ?? undefined" :alt="actorName(n)" size="sm" />
              <span class="absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-default">
                <UIcon :name="iconFor(n.type)" class="size-3 text-muted" />
              </span>
            </span>
            <p class="min-w-0 flex-1 text-xs leading-5 text-default">
              <span class="font-medium text-highlighted group-hover/profile:underline">{{ actorName(n) }}</span>
              {{ ' ' + actionText(n) }}
            </p>
          </NuxtLink>
          <div v-else class="flex min-w-0 flex-1 items-center gap-2">
            <span class="relative shrink-0 rounded-full">
              <UAvatar :src="n.actor?.avatar_url ?? undefined" :alt="actorName(n)" size="sm" />
              <span class="absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-default">
                <UIcon :name="iconFor(n.type)" class="size-3 text-muted" />
              </span>
            </span>
            <p class="min-w-0 flex-1 text-xs leading-5 text-default">
              <span class="font-medium text-highlighted">{{ actorName(n) }}</span>
              {{ ' ' + actionText(n) }}
            </p>
          </div>
          <span class="shrink-0 text-[10px] text-dimmed">{{ relativeTime(n.created_at) }}</span>
          <span v-if="!n.read" class="size-1.5 shrink-0 rounded-full bg-primary" />
        </li>
        <li v-if="hasMore" class="flex justify-center py-2">
          <UButton
            :label="$t('community.notifications.loadMore')"
            color="neutral"
            variant="ghost"
            size="3xs"
            :loading="loadingMore"
            @click="loadMore"
          />
        </li>
      </ul>
    </div>
  </div>
</template>
