// The number on the app icon (Badging API).
//
// This is the one native affordance that pays off while the app is CLOSED: an
// installed Nexow on a phone home screen or a macOS dock shows "3" when three
// things want the user. Supported on iOS 16.4+ (installed only) and desktop
// Chromium; Chrome Android has no launcher badge, where it is a silent no-op.
//
// The count is the union of everything already surfaced as an unread dot inside
// the app — unread alert notices (a backend's ctx.notify lands in Account →
// Notices), community notifications, DMs — so the icon can never disagree with
// the dock. One source, three renderers.

/** Once per app load — shared across useAppBadge() calls so the native plugin
 *  and a later component cannot each attach their own unread watcher. */
let bound = false
let stopSync: (() => void) | null = null

export function useAppBadge() {
  const badgeEnabled = usePersistedBooleanState('nexow-app-badge', true)
  const { isSupported } = useNativeCapabilities()

  const badgeSupported = computed(() => isSupported('badge'))
  /** Last value we pushed to the OS — so the manager only writes on change. */
  const badgeCount = useState<number>('native-badge-count', () => 0)

  async function setBadge(count: number): Promise<void> {
    if (!import.meta.client || !badgeSupported.value) return
    try {
      if (count > 0) await navigator.setAppBadge?.(count)
      else await navigator.clearAppBadge?.()
      badgeCount.value = count
    } catch {
      // Denied or unsupported at call time (some platforms only allow it for
      // installed apps). Nothing else in the app depends on the badge.
    }
  }

  async function clearBadge(): Promise<void> {
    await setBadge(0)
  }

  /**
   * Follow the app's unread counters, once per app load (called from the native
   * plugin). Sources are read lazily inside the effect: they are auth-gated
   * composables, and a signed-out visitor must not pay for their subscriptions.
   */
  function startAppBadgeSync(): void {
    if (!import.meta.client || bound) return
    bound = true

    const notices = useNoticeHistory()
    const notifications = useCommunityNotifications()
    const widgetInvites = useWidgetShareInvites()
    const friends = useCommunityFriends()
    const dmGroups = useDmGroups()

    // The history loads lazily (the Notices tab is its usual first reader); the
    // badge needs the rows to count alerts, so it asks once here.
    void notices.load()

    const total = computed(() =>
      notices.unreadAlerts.value
      + notifications.unreadCount.value
      + widgetInvites.unseenCount.value
      + friends.totalUnread.value
      + dmGroups.unreadGroupCount.value
    )

    stopSync = watch(
      [total, badgeEnabled, badgeSupported],
      ([count, enabled]) => { void setBadge(enabled ? count : 0) },
      { immediate: true }
    )
  }

  return { badgeEnabled, badgeSupported, badgeCount, setBadge, clearBadge, startAppBadgeSync }
}

/** Drop the once-per-load latch so a suite can re-bind after the native plugin
 *  already started sync at Nuxt boot. Production never calls this. */
export function resetAppBadgeSyncForTests(): void {
  stopSync?.()
  stopSync = null
  bound = false
}
