export const COMMUNITY_ICON = 'i-lucide-users'
export type CommunityOpenTarget = 'discover' | 'following' | 'people' | 'messages' | 'inbox'

let profileNavigationTimer: number | null = null

export function useCommunity() {
  const communityOpen = usePersistedBooleanState('nexow-community-open')
  const communityActiveTab = useState<CommunityOpenTarget>('nexow-community-active-tab', () => 'discover')
  // Immersive mode: the open panel stretches over the whole app area instead of
  // the sidebar column so the media feed gets room to breathe.
  const communityExpanded = usePersistedBooleanState('nexow-community-expanded')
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
    targetTabRequest.value = { tab: 'discover', nonce: Date.now() }
    composeRequested.value++
  }

  function openCommunityTab(tab: CommunityOpenTarget) {
    communityOpen.value = true
    communityActiveTab.value = tab
    targetTabRequest.value = { tab, nonce: Date.now() }
  }

  function closeCommunity() {
    communityOpen.value = false
    communityExpanded.value = false
  }

  function clearProfileNavigation() {
    if (profileNavigationTimer) {
      if (import.meta.client) window.clearTimeout(profileNavigationTimer)
      profileNavigationTimer = null
    }
    profileNavigationPending.value = false
    profileNavigationHandle.value = null
  }

  function openCommunityProfile(username: string | null | undefined) {
    const handle = username?.trim().replace(/^@/, '')
    if (!handle) return
    const path = `/${encodeURIComponent(handle)}`
    profileNavigationHandle.value = handle
    profileNavigationPending.value = true

    closeCommunity()

    if (!import.meta.client) return

    if (window.location.pathname === path) {
      clearProfileNavigation()
      return
    }

    profileNavigationTimer = window.setTimeout(clearProfileNavigation, 8000)
    void navigateTo(path)
  }

  return {
    communityOpen,
    communityActiveTab,
    communityExpanded,
    composeRequested,
    targetTabRequest: readonly(targetTabRequest),
    profileNavigation,
    requestCompose,
    openCommunityTab,
    closeCommunity,
    clearProfileNavigation,
    openCommunityProfile
  }
}
