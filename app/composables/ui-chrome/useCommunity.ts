import { useAuth } from '~/composables/account/useAuth'
import type { ProfileSection } from '~/composables/ui-chrome/useAccount'

export const COMMUNITY_ICON = 'i-lucide-users'
// The panel's five places are 'home' | 'explore' | 'chat' (Rooms) | 'messages' |
// 'notifications'. Everything else is a name a link or a caller once used, still
// accepted and routed by CommunityPanel / openCommunityTab: 'you' → Account → Profile,
// 'discover' → Home (or Explore when the link names a view / post / category),
// 'following' / 'friends' → Home in that scope, 'search' / 'people' → the search
// over the panel, 'dao' → the DAO over the panel, 'inbox' → Notifications,
// 'contacts' → Messages, 'marketplace' → Explore.
export type CommunityOpenTarget = 'home' | 'explore' | 'chat' | 'messages' | 'notifications'
  | 'discover' | 'you' | 'dao' | 'following' | 'friends' | 'people' | 'search' | 'contacts' | 'inbox' | 'marketplace'
/** @deprecated Use ProfileSection from useAccount — Profile moved out of Community. */
export type YouSection = ProfileSection

let profileNavigationTimer: number | null = null

export function useCommunity() {
  const auth = useAuth()
  const communityOpen = usePersistedBooleanState('nexow-community-open')
  // Username whose profile is peeked inside the Community panel (null = none).
  // Set by openCommunityProfile when clicking someone else's profile from the
  // dashboard; CommunityPanel renders the slide-over.
  const profilePeekHandle = useState<string | null>('nexow-community-profile-peek', () => null)
  const communityActiveTab = useState<CommunityOpenTarget>('nexow-community-active-tab', () => 'home')
  // What the `community` query key should say — the active tab, except a narrowed
  // Discover feed, which encodes its SCOPE ('following' / 'friends'). CommunityPanel
  // owns the value (only it knows the scope); the deep-link engine owns the URL, so
  // there is exactly one writer per key.
  const communityUrlTab = useState<string>('nexow-community-url-tab', () => 'home')
  // Bumped when a widget (or similar) stages content for the composer — CommunityPanel
  // watches this to switch to Discover so the draft is visible.
  const composeRequested = useState('nexow-community-compose-request', () => 0)
  const targetTabRequest = useState<{ tab: CommunityOpenTarget, nonce: number } | null>('nexow-community-target-tab-request', () => null)
  const profileNavigationPending = useState('nexow-community-profile-navigation-pending', () => false)
  const profileNavigationHandle = useState<string | null>('nexow-community-profile-navigation-handle', () => null)
  const profileNavigation = {
    pending: readonly(profileNavigationPending),
    handle: readonly(profileNavigationHandle)
  }

  function requestCompose() {
    communityOpen.value = true
    targetTabRequest.value = { tab: 'home', nonce: Date.now() }
    composeRequested.value++
  }

  function openCommunityTab(tab: CommunityOpenTarget) {
    // Legacy: Community → You moved to Account → Profile. Close Community so
    // the two side panels don't stack.
    if (tab === 'you') {
      closeCommunity()
      useAccount().openAccountTab('profile')
      return
    }
    communityOpen.value = true
    communityActiveTab.value = tab
    // What the address bar should say until the panel (loaded on demand) is there
    // to publish it itself — otherwise the deep-link engine mirrors the default.
    communityUrlTab.value = tab
    targetTabRequest.value = { tab, nonce: Date.now() }
  }

  /** @deprecated Use openProfileSection from useAccount. */
  function openYouSection(section: YouSection) {
    useAccount().openProfileSection(section)
  }

  function closeCommunity() {
    communityOpen.value = false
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
   *  Account → Profile, any other profile opens the in-panel peek — the feed
   *  stays where it was. Off the dashboard (public /community, /p/<id>, profile
   *  pages) it navigates to the full profile page as before. */
  function openCommunityProfile(username: string | null | undefined) {
    const handle = username?.trim().replace(/^@/, '')
    if (!handle) return

    if (!import.meta.client) return

    if (window.location.pathname === '/') {
      const own = auth.profile.value?.username?.toLowerCase()
      if (own && own === handle.toLowerCase()) {
        closeCommunity()
        useAccount().openAccountTab('profile')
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
    composeRequested,
    targetTabRequest: readonly(targetTabRequest),
    profileNavigation,
    profilePeekHandle: readonly(profilePeekHandle),
    requestCompose,
    openCommunityTab,
    openYouSection,
    closeCommunity,
    closeProfilePeek,
    clearProfileNavigation,
    openCommunityProfile
  }
}
