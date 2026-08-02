import { useAuth } from '~/composables/account/useAuth'

export const COMMUNITY_ICON = 'i-lucide-share-2'
// Real tabs are 'discover' | 'you' | 'dao'. The rest are accepted for backward
// compat (old deep links / callers) and routed by CommunityPanel: 'following'
// → Discover in following scope, 'people' → Discover with the search popover
// open, 'messages'/'inbox' → the floating dock popups.
export type CommunityOpenTarget = 'discover' | 'you' | 'dao' | 'following' | 'people' | 'messages' | 'inbox'
/** The You tab's fixed inner sections (boards add their own ids at runtime). */
export type YouSection = 'feed' | 'inbox' | 'requests' | 'saved' | 'badges'

let profileNavigationTimer: number | null = null

export function useCommunity() {
  const auth = useAuth()
  const communityOpen = usePersistedBooleanState('nexow-community-open')
  // Username whose profile is peeked inside the Community panel (null = none).
  // Set by openCommunityProfile when clicking someone else's profile from the
  // dashboard; CommunityPanel renders the slide-over.
  const profilePeekHandle = useState<string | null>('nexow-community-profile-peek', () => null)
  const communityActiveTab = useState<CommunityOpenTarget>('nexow-community-active-tab', () => 'discover')
  // What the `community` query key should say — the active tab, except a narrowed
  // Discover feed, which encodes its SCOPE ('following' / 'contacts'). CommunityPanel
  // owns the value (only it knows the scope); the deep-link engine owns the URL, so
  // there is exactly one writer per key.
  const communityUrlTab = useState<string>('nexow-community-url-tab', () => 'discover')
  // Immersive mode: the open panel stretches over the whole app area instead of
  // the sidebar column so the media feed gets room to breathe.
  const communityExpanded = usePersistedBooleanState('nexow-community-expanded')
  // Bumped when a widget (or similar) stages content for the composer — CommunityPanel
  // watches this to switch to Discover so the draft is visible.
  const composeRequested = useState('nexow-community-compose-request', () => 0)
  const targetTabRequest = useState<{ tab: CommunityOpenTarget, nonce: number } | null>('nexow-community-target-tab-request', () => null)
  // "Open the You tab AT this section" intent. The You tab's inner tab is its own
  // component state; this is the only channel outside surfaces (a notification
  // row, a deep link) have to point at one. Nonce so repeat requests re-fire.
  const youSectionRequest = useState<{ section: YouSection, nonce: number } | null>(
    'nexow-community-you-section-request',
    () => null
  )
  const profileNavigationPending = useState('nexow-community-profile-navigation-pending', () => false)
  const profileNavigationHandle = useState<string | null>('nexow-community-profile-navigation-handle', () => null)
  const profileNavigation = {
    pending: readonly(profileNavigationPending),
    handle: readonly(profileNavigationHandle)
  }

  function requestCompose() {
    communityOpen.value = true
    targetTabRequest.value = { tab: 'discover', nonce: Date.now() }
    composeRequested.value++
  }

  function openCommunityTab(tab: CommunityOpenTarget) {
    communityOpen.value = true
    communityActiveTab.value = tab
    targetTabRequest.value = { tab, nonce: Date.now() }
  }

  /** Open Community → You already scrolled to one of its sections. */
  function openYouSection(section: YouSection) {
    openCommunityTab('you')
    youSectionRequest.value = { section, nonce: Date.now() }
  }

  /** The You tab clears the request once it has honoured it — otherwise the
   *  next mount would replay a months-old intent and override the user's tab. */
  function clearYouSectionRequest() {
    youSectionRequest.value = null
  }

  function closeCommunity() {
    communityOpen.value = false
    communityExpanded.value = false
    profilePeekHandle.value = null
  }

  function closeProfilePeek() {
    profilePeekHandle.value = null
  }

  function clearProfileNavigation() {
    if (profileNavigationTimer) {
      if (import.meta.client) window.clearTimeout(profileNavigationTimer)
      profileNavigationTimer = null
    }
    profileNavigationPending.value = false
    profileNavigationHandle.value = null
  }

  /** Route a profile click by context. On the dashboard: your own profile opens
   *  Community → You (your profile + editor live there now), any other profile
   *  opens the in-panel peek — the feed stays where it was. Off the dashboard
   *  (public /community, /p/<id>, profile pages) it navigates to the full
   *  profile page as before. */
  function openCommunityProfile(username: string | null | undefined) {
    const handle = username?.trim().replace(/^@/, '')
    if (!handle) return

    if (!import.meta.client) return

    if (window.location.pathname === '/') {
      const own = auth.profile.value?.username?.toLowerCase()
      if (own && own === handle.toLowerCase()) {
        openCommunityTab('you')
        return
      }
      communityOpen.value = true
      profilePeekHandle.value = handle
      return
    }

    const path = `/${encodeURIComponent(handle)}`
    profileNavigationHandle.value = handle
    profileNavigationPending.value = true

    if (window.location.pathname === path) {
      closeCommunity()
      clearProfileNavigation()
      return
    }

    // Deliberately NOT closing the panel here: flipping communityOpen fires the
    // panel's URL-sync watcher, whose router.replace() (dropping ?panel=…)
    // cancels the in-flight push to the profile and strands the user on the
    // dashboard. The panel closes itself once route.path leaves '/' — that
    // branch never rewrites the query, so the navigation goes through.
    profileNavigationTimer = window.setTimeout(clearProfileNavigation, 8000)
    void navigateTo(path)
  }

  return {
    communityOpen,
    communityActiveTab,
    communityUrlTab,
    communityExpanded,
    composeRequested,
    targetTabRequest: readonly(targetTabRequest),
    youSectionRequest: readonly(youSectionRequest),
    profileNavigation,
    profilePeekHandle: readonly(profilePeekHandle),
    requestCompose,
    openCommunityTab,
    openYouSection,
    clearYouSectionRequest,
    closeCommunity,
    closeProfilePeek,
    clearProfileNavigation,
    openCommunityProfile
  }
}
