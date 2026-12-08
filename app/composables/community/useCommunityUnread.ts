// What is waiting for the viewer in the Community panel, per place and in total:
// unread rooms, unread direct messages, and notifications that want an answer
// (answerable notifications + pending connection requests).
//
// One reading for every surface that shows it — the panel's own tabs and the
// Community toggle in the canvas header — so they can never disagree. It only READS
// the shared singleton stores; who loads them is unchanged (the Community panel
// loads DMs and requests at boot and rooms while it is open, the dock subscribes
// the notifications).
import { ANSWERABLE_NOTIFICATION_TYPES } from '~/composables/community/useCommunityNotifications'

export function useCommunityUnread() {
  const chatRooms = useChatRooms()
  const friends = useCommunityFriends()
  const notifications = useCommunityNotifications()
  const connectionRequests = useConnectionRequests()

  const rooms = computed(() => chatRooms.unreadRoomCount.value)
  const messages = computed(() => friends.totalUnread.value)
  const alerts = computed(() =>
    connectionRequests.incomingCount.value
    + notifications.items.value.filter(
      n => !n.read && (ANSWERABLE_NOTIFICATION_TYPES as readonly string[]).includes(n.type)
    ).length
  )
  const total = computed(() => rooms.value + messages.value + alerts.value)

  return { rooms, messages, notifications: alerts, total }
}

/** A count as a badge reads it: nothing at 0, capped so it never widens its host. */
export function unreadBadge(count: number): string | undefined {
  if (count <= 0) return undefined
  return count > 99 ? '99+' : String(count)
}
