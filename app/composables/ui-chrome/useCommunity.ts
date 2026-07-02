export function useCommunity() {
  const communityOpen = usePersistedBooleanState('nexow-community-open')
  return { communityOpen }
}
