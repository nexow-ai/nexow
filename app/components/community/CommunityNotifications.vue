<script setup lang="ts">
// The notifications inbox (auth-only). Reads the shared singleton store; the panel
// owns loading + realtime. Rows are actionable: like/comment/mention/reply open
// the post (marking the row read on the way), follow opens the actor's profile
// (in-panel peek on the dashboard), and a connection request opens Account →
// Inbox → Requests, where the note and the Accept/Decline buttons live. Each
// row deletes on hover; the header can mark-all-read or clear the whole inbox
// (two-step confirm, no modal).
//
// Widgets sent privately to the viewer sit on top as invitations that are answered
// in place (ShareWidgetInviteNotification). They are not `profile_notifications`
// rows — the inbox reads the pending shares themselves — so clear-all leaves them:
// an invitation goes away by being answered.
import type { CommunityNotification } from '~/types/profileFeed'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'

/** `closable` adds an ✕ to the header (popup shell mode) emitting `close`. */
defineProps<{ closable?: boolean }>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n({ useScope: 'global' })

function openInCommunity() {
  emit('close')
  useCommunity().openCommunityTab('notifications')
}
const { relativeTime } = useRelativeTime(() => t('community.time.now'))
const { items, loading, loadingMore, hasMore, unreadCount, loadMore, markAllRead, markOneRead, removeOne, clearAll } = useCommunityNotifications()
const widgetInvites = useWidgetShareInvites()
const inviteIds = widgetInvites.incomingIds
const unreadTotal = computed(() => unreadCount.value + widgetInvites.unseenCount.value)
/** The invitation the arrival toast pointed at, while it is still unanswered. */
const highlightedInvite = computed(() => widgetInvites.arrival.value?.shareId ?? null)
function onMarkAllRead() {
  widgetInvites.markAllSeen()
  void markAllRead()
}
// The popup opening is the moment to re-read: an invitation answered on another
// device, or taken back, is not announced live.
onMounted(() => { void widgetInvites.loadIncoming() })
const osNotify = useOsNotifications()
const { openCommunityProfile, openCommunityTab } = useCommunity()
const router = useRouter()
const route = useRoute()
const { openInboxSection } = useAccount()
const modalPostId = ref<string | null>(null)
/** The open post came from a comment, reply or mention: its comments open with it. */
const modalFromComment = ref(false)

function actorName(n: CommunityNotification): string {
  return n.actor?.display_name || n.actor?.username || t('community.post.unnamed')
}

function actionText(n: CommunityNotification): string {
  return t(`community.notifications.actions.${n.type}`)
}

function iconFor(type: CommunityNotification['type']): string {
  if (type === 'like' || type === 'comment_like') return 'i-lucide-heart'
  if (type === 'comment') return 'i-lucide-message-circle'
  if (type === 'reply') return 'i-lucide-reply'
  if (type === 'mention') return 'i-lucide-at-sign'
  if (type === 'install') return 'i-lucide-package-plus'
  if (type === 'connection_request') return 'i-lucide-user-round-plus'
  if (type === 'connection_accepted') return 'i-lucide-handshake'
  if (type === 'collab_invite') return 'i-lucide-users'
  if (type === 'dao_result') return 'i-lucide-landmark'
  if (type === 'dao_bounty') return 'i-lucide-badge-dollar-sign'
  if (type === 'dao_alert') return 'i-lucide-shield-alert'
  if (type === 'room_live') return 'i-lucide-radio'
  if (type === 'room_live_soon') return 'i-lucide-calendar-clock'
  if (type === 'room_mention') return 'i-lucide-at-sign'
  if (type === 'room_reply') return 'i-lucide-reply'
  return 'i-lucide-user-plus'
}

// Post-scoped notifications open the post; a pending connection request opens
// the Requests tab (the only place it can be answered); everything else opens
// the actor's profile.
function onRowClick(n: CommunityNotification) {
  void markOneRead(n)
  if (n.type === 'connection_request') {
    openInboxSection('requests')
    emit('close')
    return
  }
  // A live-screen invite opens the screen itself. There is nothing to "answer" —
  // access was granted when the invite was written; the notification is how you
  // find it.
  if (n.type === 'collab_invite' && n.collab_session_id) {
    void useCollabWorkspace().open(n.collab_session_id)
    emit('close')
    return
  }
  // Room notifications (going live, a mention, a reply) open that room (Community → Rooms).
  if (n.chat_room_id && (n.type === 'room_live' || n.type === 'room_live_soon' || n.type === 'room_mention' || n.type === 'room_reply')) {
    openCommunityTab('chat')
    void router.replace({ path: '/', query: { ...route.query, community: 'chat', room: n.chat_room_id } })
    emit('close')
    return
  }
  // DAO notifications open the proposal in the Community panel's DAO tab.
  if (n.dao_proposal_id) {
    openCommunityTab('dao')
    void router.replace({ path: '/', query: { ...route.query, community: 'dao', proposal: n.dao_proposal_id } })
    emit('close')
    return
  }
  if (n.post_id) {
    modalFromComment.value = ['comment', 'reply', 'mention'].includes(n.type)
    modalPostId.value = n.post_id
    return
  }
  openCommunityProfile(n.actor?.username)
}

function onActorClick(event: MouseEvent, n: CommunityNotification) {
  event.stopPropagation()
  void markOneRead(n)
  openCommunityProfile(n.actor?.username)
}

function onDelete(event: MouseEvent, n: CommunityNotification) {
  event.stopPropagation()
  void removeOne(n)
}

// Clear-all is destructive → the button asks once (reverts after 3s untouched).
const confirmingClear = ref(false)
let confirmTimer: ReturnType<typeof setTimeout> | null = null
function onClearAll() {
  if (!confirmingClear.value) {
    confirmingClear.value = true
    confirmTimer = setTimeout(() => {
      confirmingClear.value = false
      confirmTimer = null
    }, 3000)
    return
  }
  if (confirmTimer) clearTimeout(confirmTimer)
  confirmTimer = null
  confirmingClear.value = false
  void clearAll()
}
onBeforeUnmount(() => {
  if (confirmTimer) clearTimeout(confirmTimer)
})

</script>

<template>
  <div class="flex h-full flex-col">
    <!-- Icon actions (tooltips carry the labels) so the title never truncates,
         even at popup width. Clear-all keeps its two-step confirm as a short
         label so the destructive step stays explicit. -->
    <div class="flex shrink-0 items-center justify-between gap-2 border-b border-default px-3 py-1.5">
      <span class="min-w-0 shrink-0 text-xs font-semibold text-highlighted">{{ $t('community.notifications.title') }}</span>
      <div class="flex items-center gap-1">
        <!-- The popup is the quick look; the place itself is Community → Notifications. -->
        <UButton
          v-if="closable"
          icon="i-lucide-panel-right-open"
          :label="t('community.navigation.openInCommunity')"
          color="neutral"
          variant="ghost"
          size="3xs"
          data-testid="notifications-open-community"
          @click="openInCommunity"
        />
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
        <UTooltip v-if="unreadTotal > 0" :text="$t('community.notifications.markAllRead')">
          <UButton
            icon="i-lucide-check-check"
            color="neutral"
            variant="ghost"
            size="3xs"
            square
            :aria-label="$t('community.notifications.markAllRead')"
            @click="onMarkAllRead"
          />
        </UTooltip>
        <UTooltip v-if="items.length" :text="$t('community.notifications.clearAll')">
          <UButton
            icon="i-lucide-trash-2"
            :label="confirmingClear ? $t('community.notifications.clearAllConfirm') : undefined"
            :color="confirmingClear ? 'error' : 'neutral'"
            :variant="confirmingClear ? 'soft' : 'ghost'"
            size="3xs"
            :square="!confirmingClear"
            :aria-label="$t('community.notifications.clearAll')"
            @click="onClearAll"
          />
        </UTooltip>
        <UButton
          v-if="closable"
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="3xs"
          square
          :aria-label="$t('community.notifications.close')"
          @click="emit('close')"
        />
      </div>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto">
      <div v-if="loading && !items.length && !inviteIds.length" class="flex justify-center py-6">
        <UiLoadingSkeleton />
      </div>

      <div v-else-if="!items.length && !inviteIds.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
        <UIcon name="i-lucide-bell" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ $t('community.notifications.empty') }}</p>
      </div>

      <ul v-else class="flex flex-col">
        <ShareWidgetInviteNotification
          v-for="id in inviteIds"
          :key="`invite-${id}`"
          :share-id="id"
          :highlighted="highlightedInvite === id"
          @close="emit('close')"
        />
        <li
          v-for="n in items"
          :key="n.id"
          class="group/notif flex cursor-pointer items-center gap-2 border-b border-default px-3 py-2.5 transition-colors hover:bg-elevated/60"
          :class="n.read ? '' : 'bg-primary/5'"
          @click="onRowClick(n)"
        >
          <button
            type="button"
            class="group/profile shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            :aria-label="actorName(n)"
            @click="onActorClick($event, n)"
          >
            <span class="relative block rounded-full">
              <UAvatar :src="n.actor?.avatar_url ?? undefined" :alt="actorName(n)" size="sm" />
              <span class="absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-default">
                <UIcon :name="iconFor(n.type)" class="size-3 text-muted" />
              </span>
            </span>
          </button>
          <p class="min-w-0 flex-1 text-xs leading-5 text-default">
            <button
              type="button"
              class="font-medium text-highlighted hover:underline focus:outline-none"
              @click="onActorClick($event, n)"
            >{{ actorName(n) }}</button>
            {{ ' ' + actionText(n) }}
          </p>
          <span class="shrink-0 text-[10px] text-dimmed">{{ relativeTime(n.created_at) }}</span>
          <span v-if="!n.read" class="size-1.5 shrink-0 rounded-full bg-primary" />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="3xs"
            square
            class="shrink-0 opacity-0 transition-opacity group-hover/notif:opacity-100 focus-visible:opacity-100"
            :aria-label="$t('community.notifications.delete')"
            @click="onDelete($event, n)"
          />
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

    <CommunityPostModal v-model:post-id="modalPostId" :start-with-comments="modalFromComment" />
  </div>
</template>
