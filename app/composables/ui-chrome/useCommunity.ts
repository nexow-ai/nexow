export const COMMUNITY_ICON = 'i-lucide-users'

export function useCommunity() {
  const communityOpen = usePersistedBooleanState('nexow-community-open')
  // Bumped when a widget (or similar) stages content for the composer — CommunityPanel
  // watches this to switch to Discover so the draft is visible.
  const composeRequested = useState('nexow-community-compose-request', () => 0)

  function requestCompose() {
    communityOpen.value = true
    composeRequested.value++
  }

  return { communityOpen, composeRequested, requestCompose }
}
