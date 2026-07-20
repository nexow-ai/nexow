// Total community unread — notification inbox + DM messages — for the header
// toggle badge. Reads the two singletons; CommunityPanel keeps them loaded and
// live from auth (not panel-open), so the count works with the panel closed.
export function useCommunityUnread() {
  const { unreadCount } = useCommunityNotifications()
  const { totalUnread } = useCommunityContacts()
  const { unreadGroupCount } = useDmGroups()
  const communityUnread = computed(() => unreadCount.value + totalUnread.value + unreadGroupCount.value)
  return { communityUnread }
}
